const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')
const Path = require('path')
const os = require('os')
const fs = require('fs')

const Database = require('../../../server/Database')
const fsExtra = require('../../../server/libs/fsExtra')
const Logger = require('../../../server/Logger')
const Watcher = require('../../../server/Watcher')
const LibraryItemScanner = require('../../../server/scanner/LibraryItemScanner')
const SocketAuthority = require('../../../server/SocketAuthority')
const RenameManager = require('../../../server/managers/RenameManager')
const { filePathToPOSIX } = require('../../../server/utils/fileUtils')

describe('RenameManager', () => {
  const template = '{author}/{series}/{sequence} - {title}'
  let rootDir
  let metadataDir
  let library

  /**
   * Create a book library item on disk and in the database
   */
  async function createBookItem({ relPath, title, authorName, seriesName, sequence }) {
    const itemPath = Path.posix.join(rootDir, relPath)
    fs.mkdirSync(itemPath, { recursive: true })
    fs.writeFileSync(Path.join(itemPath, 'track.mp3'), 'audio')

    const book = await Database.bookModel.create({ title, audioFiles: [], tags: [], narrators: [], genres: [], chapters: [] })
    const libraryItem = await Database.libraryItemModel.create({
      path: itemPath,
      relPath,
      ino: String(fs.statSync(itemPath, { bigint: true }).ino),
      isFile: false,
      isMissing: false,
      libraryFiles: [],
      mediaId: book.id,
      mediaType: 'book',
      libraryId: library.id,
      libraryFolderId: library.libraryFolders[0].id
    })

    if (authorName) {
      const author = await Database.authorModel.create({ name: authorName, libraryId: library.id })
      await Database.bookAuthorModel.create({ bookId: book.id, authorId: author.id })
    }
    if (seriesName) {
      const series = await Database.seriesModel.create({ name: seriesName, libraryId: library.id })
      await Database.bookSeriesModel.create({ bookId: book.id, seriesId: series.id, sequence })
    }
    return libraryItem.id
  }

  function getExpandedItems(ids) {
    return Database.libraryItemModel.findAllExpandedWhere({ id: ids })
  }

  async function rename(ids, { preview = false, busyLibraryItemIds = new Set() } = {}) {
    return RenameManager.renameLibraryItems(await getExpandedItems(ids), library, template, busyLibraryItemIds, preview)
  }

  beforeEach(async () => {
    global.ServerSettings = { metadataFileFormat: 'json' }
    metadataDir = fs.mkdtempSync(Path.join(os.tmpdir(), 'abs-rename-metadata-'))
    global.MetadataPath = metadataDir
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    rootDir = filePathToPOSIX(fs.mkdtempSync(Path.join(os.tmpdir(), 'abs-rename-')))
    const newLibrary = await Database.libraryModel.create({ name: 'Books', mediaType: 'book' })
    await Database.libraryFolderModel.create({ path: rootDir, libraryId: newLibrary.id })
    library = await Database.libraryModel.findByIdWithFolders(newLibrary.id)

    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'debug')
    sinon.stub(Watcher, 'addIgnoreDir')
    sinon.stub(Watcher, 'removeIgnoreDir')
    sinon.stub(LibraryItemScanner, 'scanLibraryItem').resolves()
  })

  afterEach(async () => {
    sinon.restore()
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(metadataDir, { recursive: true, force: true })
    await Database.sequelize.sync({ force: true })
  })

  describe('preview', () => {
    it('plans the target path without touching the files', async () => {
      const id = await createBookItem({ relPath: 'Brandon Sanderson - Way of Kings', title: 'The Way of Kings', authorName: 'Brandon Sanderson', seriesName: 'The Stormlight Archive', sequence: '1' })

      const [plan] = await rename([id], { preview: true })

      expect(plan.status).to.equal('rename')
      expect(plan.newRelPath).to.equal('Brandon Sanderson/The Stormlight Archive/1 - The Way of Kings')
      expect(plan.newPath).to.equal(`${rootDir}/Brandon Sanderson/The Stormlight Archive/1 - The Way of Kings`)
      expect(fs.existsSync(Path.join(rootDir, 'Brandon Sanderson - Way of Kings'))).to.be.true
    })

    it('reports items already at their target path as unchanged', async () => {
      const id = await createBookItem({ relPath: 'Andy Weir/Project Hail Mary', title: 'Project Hail Mary', authorName: 'Andy Weir' })

      const [plan] = await rename([id], { preview: true })

      expect(plan.status).to.equal('unchanged')
    })

    it('reports a conflict when a folder already exists at the target path', async () => {
      const id = await createBookItem({ relPath: 'phm', title: 'Project Hail Mary', authorName: 'Andy Weir' })
      fs.mkdirSync(Path.join(rootDir, 'Andy Weir', 'Project Hail Mary'), { recursive: true })

      const [plan] = await rename([id], { preview: true })

      expect(plan.status).to.equal('conflict')
      expect(plan.reason).to.include('already uses')
    })

    it('reports a conflict when the target folder is inside another library item', async () => {
      await createBookItem({ relPath: 'Frank Herbert/Dune', title: 'Dune', authorName: 'Frank Herbert' })
      const id = await createBookItem({ relPath: 'messiah', title: 'Dune Messiah', authorName: 'Frank Herbert', seriesName: 'Dune', sequence: '2' })

      const [plan] = await rename([id], { preview: true })

      expect(plan.status).to.equal('conflict')
      expect(plan.reason).to.include('inside a library item')
    })

    it('reports items being played as conflicts', async () => {
      const id = await createBookItem({ relPath: 'phm', title: 'Project Hail Mary', authorName: 'Andy Weir' })

      const [plan] = await rename([id], { preview: true, busyLibraryItemIds: new Set([id]) })

      expect(plan.status).to.equal('conflict')
      expect(plan.reason).to.include('being played')
    })
  })

  describe('rename', () => {
    it('moves the folder and rescans the library item at its new path', async () => {
      const id = await createBookItem({ relPath: 'Incoming/way of kings', title: 'The Way of Kings', authorName: 'Brandon Sanderson', seriesName: 'The Stormlight Archive', sequence: '1' })

      const [result] = await rename([id])

      const newRelPath = 'Brandon Sanderson/The Stormlight Archive/1 - The Way of Kings'
      expect(result.status).to.equal('renamed')
      expect(fs.existsSync(Path.join(rootDir, newRelPath, 'track.mp3'))).to.be.true
      expect(fs.existsSync(Path.join(rootDir, 'Incoming')), 'empty source folders are removed').to.be.false
      expect(LibraryItemScanner.scanLibraryItem.calledOnceWith(id, { path: `${rootDir}/${newRelPath}`, relPath: newRelPath })).to.be.true
    })

    it('writes the metadata file before the move, so the rescan keeps the metadata instead of reading it from the path', async () => {
      const id = await createBookItem({ relPath: 'wok', title: 'The Way of Kings', authorName: 'Brandon Sanderson', seriesName: 'The Stormlight Archive', sequence: '1' })
      const readMetadataFile = (path) => JSON.parse(fs.readFileSync(path, 'utf8'))

      global.ServerSettings.storeMetadataWithItem = true
      LibraryItemScanner.scanLibraryItem.callsFake((_, { path }) => {
        const metadata = readMetadataFile(Path.join(path, 'metadata.json'))
        expect(metadata).to.include({ title: 'The Way of Kings' })
        expect(metadata.series).to.deep.equal(['The Stormlight Archive #1'])
      })
      const [inItemFolder] = await rename([id])
      expect(inItemFolder.status).to.equal('renamed')

      global.ServerSettings.storeMetadataWithItem = false
      await fsExtra.move(inItemFolder.newPath, Path.join(rootDir, 'wok'))
      await Database.libraryItemModel.update({ path: Path.posix.join(rootDir, 'wok'), relPath: 'wok' }, { where: { id } })
      LibraryItemScanner.scanLibraryItem.resetBehavior()
      const [inMetadataFolder] = await rename([id])
      expect(inMetadataFolder.status).to.equal('renamed')
      expect(readMetadataFile(Path.join(metadataDir, 'items', id, 'metadata.json'))).to.include({ title: 'The Way of Kings' })
    })

    it('restores the track order and exclusions set manually, which the rescan resets', async () => {
      const id = await createBookItem({ relPath: 'wok', title: 'The Way of Kings', authorName: 'Brandon Sanderson' })
      const libraryItem = await Database.libraryItemModel.findByPk(id)
      const track = (ino, index, exclude) => ({ ino, index, exclude, manuallyVerified: true, metadata: { filename: `${ino}.mp3` } })
      await Database.bookModel.update({ audioFiles: [track('2', -1, true), track('3', 1, false), track('1', 2, false)] }, { where: { id: libraryItem.mediaId } })
      LibraryItemScanner.scanLibraryItem.callsFake(() => Database.bookModel.update({ audioFiles: ['1', '2', '3'].map((ino, i) => track(ino, i + 1, false)) }, { where: { id: libraryItem.mediaId } }))
      sinon.stub(SocketAuthority, 'libraryItemEmitter')

      const [result] = await rename([id])

      const book = await Database.bookModel.findByPk(libraryItem.mediaId)
      expect(result.status).to.equal('renamed')
      expect(book.audioFiles.map((af) => [af.ino, af.index, af.exclude])).to.deep.equal([
        ['2', -1, true],
        ['3', 1, false],
        ['1', 2, false]
      ])
      expect(SocketAuthority.libraryItemEmitter.calledWith('item_updated')).to.be.true
    })

    it('leaves items with a conflict untouched and renames the others', async () => {
      const id1 = await createBookItem({ relPath: 'a', title: 'Dune', authorName: 'Frank Herbert' })
      const id2 = await createBookItem({ relPath: 'b', title: 'Dune', authorName: 'Frank Herbert' })

      const results = await rename([id1, id2])

      expect(results.map((r) => r.status).sort()).to.deep.equal(['conflict', 'renamed'])
      expect(fs.existsSync(results.find((r) => r.status === 'conflict').currentPath)).to.be.true
    })

    it('reports a failure when the move fails, removing the folders created for it', async () => {
      const id = await createBookItem({ relPath: 'phm', title: 'Project Hail Mary', authorName: 'Andy Weir' })
      sinon.stub(Logger, 'error')
      sinon.stub(fsExtra, 'move').rejects(new Error('permission denied'))

      const [result] = await rename([id])

      expect(result.status).to.equal('failed')
      expect(fs.existsSync(Path.join(rootDir, 'phm', 'track.mp3'))).to.be.true
      expect(fs.existsSync(Path.join(rootDir, 'Andy Weir'))).to.be.false
      expect(LibraryItemScanner.scanLibraryItem.called).to.be.false
    })
  })
})
