const { expect } = require('chai')
const sinon = require('sinon')

const Logger = require('../../server/Logger')
const Watcher = require('../../server/Watcher')

describe('Watcher', () => {
  describe('removeIgnoreDir', () => {
    let clock

    beforeEach(() => {
      clock = sinon.useFakeTimers()
      sinon.stub(Logger, 'debug')
      Watcher.ignoreDirs = []
      Watcher.pendingDirsToRemoveFromIgnore = []
    })

    afterEach(() => {
      sinon.restore()
    })

    it('stops ignoring every dir removed before the delay ends', () => {
      Watcher.addIgnoreDir('/books/a')
      Watcher.addIgnoreDir('/books/b')
      Watcher.removeIgnoreDir('/books/a')
      Watcher.removeIgnoreDir('/books/b')

      clock.tick(5000)

      expect(Watcher.ignoreDirs).to.deep.equal([])
    })
  })
})
