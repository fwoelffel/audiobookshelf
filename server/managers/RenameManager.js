const Path = require('path')
const fs = require('../libs/fsExtra')
const Logger = require('../Logger')
const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')
const Watcher = require('../Watcher')
const LibraryItemScanner = require('../scanner/LibraryItemScanner')
const { filePathToPOSIX, getIno, isStrictSubPath } = require('../utils/fileUtils')
const { getBookTemplateValues, renderPathTemplate } = require('../utils/libraryItemPathTemplate')

/**
 * @typedef RenamePlan
 * @property {string} libraryItemId
 * @property {string} title
 * @property {string} currentPath
 * @property {string} currentRelPath
 * @property {string|null} newPath
 * @property {string|null} newRelPath
 * @property {'rename'|'renamed'|'failed'|'unchanged'|'conflict'|'unsupported'} status
 * @property {string|null} reason
 */

class RenameManager {
  /**
   * Plan, and unless preview is set move, library item folders to the path given by the template
   *
   * @param {import('../models/LibraryItem').LibraryItemExpanded[]} libraryItems
   * @param {import('../models/Library')} library with libraryFolders
   * @param {string} template validated with validatePathTemplate
   * @param {Set<string>} busyLibraryItemIds items with an open playback session
   * @param {boolean} preview
   * @returns {Promise<RenamePlan[]>}
   */
  async renameLibraryItems(libraryItems, library, template, busyLibraryItemIds, preview) {
    const libraryItemPaths = await Database.libraryItemModel.findAll({ where: { libraryId: library.id }, attributes: ['path'] })
    const itemPaths = new Set(libraryItemPaths.map((li) => filePathToPOSIX(li.path)))

    const plans = []
    for (const libraryItem of libraryItems) {
      const libraryFolderPath = filePathToPOSIX(library.libraryFolders.find((f) => f.id === libraryItem.libraryFolderId)?.path)
      const plan = await this.getRenamePlan(libraryItem, libraryFolderPath, template, itemPaths, busyLibraryItemIds)
      plans.push(plan)
      if (preview || plan.status !== 'rename') continue

      try {
        await this.moveLibraryItem(plan, libraryFolderPath, libraryItem)
        itemPaths.delete(plan.currentPath)
        plan.status = 'renamed'
      } catch (error) {
        Logger.error(`[RenameManager] Failed to rename library item "${plan.title}"`, error)
        itemPaths.delete(plan.newPath)
        plan.status = 'failed'
        plan.reason = error.message
      }
    }
    return plans
  }

  /**
   * Where a library item folder would move, reserving the new path in itemPaths
   *
   * @param {import('../models/LibraryItem').LibraryItemExpanded} libraryItem
   * @param {string} [libraryFolderPath]
   * @param {string} template
   * @param {Set<string>} itemPaths paths of the library items
   * @param {Set<string>} busyLibraryItemIds
   * @returns {Promise<RenamePlan>}
   */
  async getRenamePlan(libraryItem, libraryFolderPath, template, itemPaths, busyLibraryItemIds) {
    const currentPath = filePathToPOSIX(libraryItem.path)
    /** @type {RenamePlan} */
    const plan = {
      libraryItemId: libraryItem.id,
      title: libraryItem.media?.title || null,
      currentPath,
      currentRelPath: libraryItem.relPath,
      newPath: null,
      newRelPath: null,
      status: 'unsupported',
      reason: null
    }

    if (libraryItem.isFile || libraryItem.isMissing || !libraryFolderPath) {
      plan.reason = 'Only book folders found in a library folder can be renamed'
      return plan
    }
    const newRelPath = renderPathTemplate(template, getBookTemplateValues(libraryItem.media))
    if (!newRelPath) {
      plan.reason = 'The book has no title'
      return plan
    }
    plan.newRelPath = newRelPath
    plan.newPath = Path.posix.join(libraryFolderPath, newRelPath)

    const targetExists = await fs.pathExists(plan.newPath)
    // A case-only change on a case-insensitive file system resolves to the current folder
    if (plan.newPath === currentPath || (targetExists && (await getIno(plan.newPath)) === libraryItem.ino)) {
      plan.status = 'unchanged'
      return plan
    }

    const parentDirs = newRelPath
      .split('/')
      .slice(0, -1)
      .map((_, i, dirs) => Path.posix.join(libraryFolderPath, ...dirs.slice(0, i + 1)))
    plan.status = 'conflict'
    if (busyLibraryItemIds.has(libraryItem.id)) {
      plan.reason = 'The library item is being played'
    } else if (targetExists || itemPaths.has(plan.newPath)) {
      plan.reason = 'A file, folder or library item already uses the target path'
    } else if (parentDirs.some((dir) => itemPaths.has(dir))) {
      plan.reason = 'The target folder is inside a library item'
    } else {
      plan.status = 'rename'
      itemPaths.add(plan.newPath)
    }
    return plan
  }

  /**
   * Move the folder and rescan the library item, as the watcher does when an item folder is renamed
   *
   * @param {RenamePlan} plan
   * @param {string} libraryFolderPath
   * @param {import('../models/LibraryItem').LibraryItemExpanded} libraryItem before the move
   */
  async moveLibraryItem(plan, libraryFolderPath, libraryItem) {
    const { currentPath: oldPath, newPath, newRelPath } = plan
    Logger.info(`[RenameManager] Moving library item "${plan.title}" from "${oldPath}" to "${newPath}"`)

    Watcher.addIgnoreDir(oldPath)
    Watcher.addIgnoreDir(newPath)
    try {
      // The rescan reads the metadata from the new path unless the metadata file overrides it
      await libraryItem.saveMetadataFile()
      await fs.move(oldPath, newPath, { overwrite: false })
      await LibraryItemScanner.scanLibraryItem(plan.libraryItemId, { path: newPath, relPath: newRelPath })
      // The rescan sorts the tracks again
      const audioFiles = libraryItem.media.audioFiles
      if (audioFiles.some((af) => af.manuallyVerified)) await this.restoreTrackOrder(plan.libraryItemId, audioFiles)
    } finally {
      // Remove parents left empty: the old path's once moved, those created for the new path otherwise
      for (let dir = Path.posix.dirname((await fs.pathExists(oldPath)) ? newPath : oldPath); isStrictSubPath(libraryFolderPath, dir); dir = Path.posix.dirname(dir)) {
        if (await fs.rmdir(dir).catch(() => true)) break // Not empty
      }
      Watcher.removeIgnoreDir(oldPath)
      Watcher.removeIgnoreDir(newPath)
    }
  }

  /**
   * Restore the track order and exclusions set manually
   *
   * @param {string} libraryItemId
   * @param {import('../models/Book').AudioFileObject[]} audioFiles before the move
   */
  async restoreTrackOrder(libraryItemId, audioFiles) {
    const libraryItem = await Database.libraryItemModel.getExpandedById(libraryItemId)
    libraryItem.media.audioFiles = libraryItem.media.audioFiles
      .map((audioFile) => {
        const previous = audioFiles.find((af) => af.ino === audioFile.ino)
        return previous ? { ...audioFile, index: previous.index, exclude: previous.exclude } : audioFile
      })
      .sort((a, b) => a.index - b.index)
    libraryItem.media.changed('audioFiles', true)
    await libraryItem.media.save()
    SocketAuthority.libraryItemEmitter('item_updated', libraryItem)
  }
}
module.exports = new RenameManager()
