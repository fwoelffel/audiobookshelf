const { expect } = require('chai')

const { DEFAULT_BOOK_PATH_TEMPLATE, validatePathTemplate, getBookTemplateValues, renderPathTemplate } = require('../../../server/utils/libraryItemPathTemplate')
const { getBookDataFromDir } = require('../../../server/utils/scandir')

describe('libraryItemPathTemplate', () => {
  describe('validatePathTemplate', () => {
    it('accepts the default template and rejects empty templates, unknown tokens and templates without {title}', () => {
      expect(validatePathTemplate(DEFAULT_BOOK_PATH_TEMPLATE)).to.be.null
      expect(validatePathTemplate('')).to.be.a('string')
      expect(validatePathTemplate('{author}/{name}')).to.include('{name}')
      expect(validatePathTemplate('{sequence:0000} - {title}')).to.include('{sequence:0000}')
      expect(validatePathTemplate('{series|Standalone}/{sequence:00|0} - {title}')).to.be.null
      expect(validatePathTemplate('{series - }{title}')).to.be.null
      expect(validatePathTemplate('{Book sequence}{title}')).to.include('{Book sequence}')
      expect(validatePathTemplate('{author}/{series}')).to.include('{title}')
    })
  })

  describe('getBookTemplateValues', () => {
    it('uses the first author, series and narrator', () => {
      const values = getBookTemplateValues({
        title: 'The Way of Kings',
        authors: [{ name: 'Brandon Sanderson' }, { name: 'Someone Else' }],
        series: [{ name: 'The Stormlight Archive', bookSeries: { sequence: '1' } }],
        narrators: ['Michael Kramer', 'Kate Reading'],
        publishedYear: '2010',
        asin: 'B003P2WO5E'
      })
      expect(values).to.include({
        author: 'Brandon Sanderson',
        authors: 'Brandon Sanderson, Someone Else',
        series: 'The Stormlight Archive',
        sequence: '1',
        narrator: 'Michael Kramer',
        narrators: 'Michael Kramer, Kate Reading',
        year: '2010',
        asin: 'B003P2WO5E',
        isbn: ''
      })
    })
  })

  describe('renderPathTemplate', () => {
    const values = {
      author: 'Brandon Sanderson',
      series: 'The Stormlight Archive',
      sequence: '1',
      title: 'The Way of Kings',
      year: '2010',
      asin: 'B003P2WO5E'
    }

    it('drops segments whose tokens are all empty and trims dangling separators', () => {
      expect(renderPathTemplate(DEFAULT_BOOK_PATH_TEMPLATE, { author: 'Andy Weir', title: 'Project Hail Mary' })).to.equal('Andy Weir/Project Hail Mary')
      expect(renderPathTemplate('{author}/{sequence}. {title}', { author: 'A', title: 'B' })).to.equal('A/B')
    })

    it('removes empty brackets left by missing values', () => {
      expect(renderPathTemplate('{author}/{title} ({year}) [{asin}]', { author: 'A', title: 'B', asin: 'X' })).to.equal('A/B [X]')
      expect(renderPathTemplate('{author}/{title} ({year}) [{asin}]', { author: 'A', title: 'B' })).to.equal('A/B')
    })

    it('keeps literal segments and strips leading dots, which hide folders from scans', () => {
      expect(renderPathTemplate('Audiobooks/{title}', { title: '.hack' })).to.equal('Audiobooks/hack')
    })

    it('never lets the template or a value leave the library folder', () => {
      expect(renderPathTemplate('{author}/{title}', { author: 'AC/DC', title: '../../etc' })).to.equal('AC-DC/etc')
      expect(renderPathTemplate('/../{author}//{title}', { author: 'A', title: 'B' })).to.equal('A/B')
    })

    it('sanitizes characters that are invalid in file names', () => {
      expect(renderPathTemplate('{title}', { title: 'Star Wars: Thrawn?' })).to.equal('Star Wars - Thrawn')
    })

    it('returns null when the title is empty once sanitized', () => {
      expect(renderPathTemplate('{author}/{title}', { author: 'A' })).to.be.null
      expect(renderPathTemplate('{author}/{title}', { author: 'A', title: '???' })).to.be.null
    })

    it('renders the default template as a path the scanner parses back to the same metadata', () => {
      const relPath = renderPathTemplate(DEFAULT_BOOK_PATH_TEMPLATE, { ...values, sequence: '2.5' })
      expect(relPath).to.equal('Brandon Sanderson/The Stormlight Archive/2.5 - The Way of Kings')
      const parsed = getBookDataFromDir(relPath)
      expect(parsed.authors).to.deep.equal(['Brandon Sanderson'])
      expect(parsed.seriesName).to.equal('The Stormlight Archive')
      expect(parsed.seriesSequence).to.equal('2.5')
      expect(parsed.title).to.equal('The Way of Kings')
    })

    it('adds the text around a token only when it has a value', () => {
      const template = '{author}/{series}/{sequence:00} - {series - }{title}{ (year)}'
      expect(renderPathTemplate(template, values)).to.equal('Brandon Sanderson/The Stormlight Archive/01 - The Stormlight Archive - The Way of Kings (2010)')
      expect(renderPathTemplate(template, { title: 'Dune', year: '1965' })).to.equal('Dune (1965)')
    })

    it('uses default values for empty tokens', () => {
      expect(renderPathTemplate('{author|Unknown Author}/{series|Standalone}/{title}', { title: 'Dune' })).to.equal('Unknown Author/Standalone/Dune')
      expect(renderPathTemplate('{author}/{series|Standalone}/{title}', values)).to.equal('Brandon Sanderson/The Stormlight Archive/The Way of Kings')
    })

    it('pads numbers with zeros, in a way the scanner parses back', () => {
      const template = '{author}/{series}/{sequence:000} - {title}'
      expect(renderPathTemplate(template, { ...values, sequence: '2.5' })).to.equal('Brandon Sanderson/The Stormlight Archive/002.5 - The Way of Kings')
      expect(renderPathTemplate(template, { ...values, sequence: 'Prequel' })).to.equal('Brandon Sanderson/The Stormlight Archive/Prequel - The Way of Kings')
      expect(getBookDataFromDir(renderPathTemplate(template, { ...values, sequence: '2' })).seriesSequence).to.equal('2')
    })
  })
})
