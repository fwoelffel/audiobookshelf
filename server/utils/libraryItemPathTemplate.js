const { sanitizeFilename } = require('./fileUtils')

/** Folder structure parsed by the scanner, see scandir getBookDataFromDir */
const DEFAULT_BOOK_PATH_TEMPLATE = '{author}/{series}/{sequence} - {title}'

const BOOK_TEMPLATE_TOKENS = ['author', 'authors', 'series', 'sequence', 'title', 'subtitle', 'year', 'narrator', 'narrators', 'asin', 'isbn']

/**
 * A token with optional text around it, padding and default, rendered only when it has a value:
 * {series - } renders "Series - ", {sequence:00} renders 2.5 as 02.5, {series|Standalone} renders Standalone without series
 */
const TOKEN_RE = /\{([^{}|:a-zA-Z0-9]*)([a-zA-Z]+)(?::(0{1,3}))?([^{}|:a-zA-Z0-9]*)(?:\|([^{}]*))?\}/g

/**
 * @param {string} template
 * @returns {string|null} error message or null when valid
 */
function validatePathTemplate(template) {
  if (typeof template !== 'string' || !template.trim()) {
    return 'Template must be a non-empty string'
  }
  const placeholders = template.match(/\{[^{}]*\}/g) || []
  const tokens = placeholders.map((placeholder) => new RegExp(`^${TOKEN_RE.source}$`).exec(placeholder)?.[2])
  const unknownTokens = placeholders.filter((_, i) => !BOOK_TEMPLATE_TOKENS.includes(tokens[i]))
  if (unknownTokens.length) {
    return `Unknown template tokens: ${unknownTokens.join(', ')}`
  }
  if (!tokens.includes('title')) {
    return 'Template must include the {title} token'
  }
  return null
}

/**
 * @param {*} value
 * @returns {string}
 */
function cleanTokenValue(value) {
  return String(value ?? '')
    .replace(/[\/\\]/g, '-')
    .trim()
}

/**
 * @param {import('../models/Book').BookExpanded} book
 * @returns {Record<string, string>}
 */
function getBookTemplateValues(book) {
  const authors = (book.authors || []).map((author) => author.name).filter(Boolean)
  const firstSeries = (book.series || [])[0]
  const narrators = (book.narrators || []).filter(Boolean)

  return {
    author: authors[0] || '',
    authors: authors.join(', '),
    series: firstSeries?.name || '',
    sequence: firstSeries?.bookSeries?.sequence || '',
    title: book.title || '',
    subtitle: book.subtitle || '',
    year: book.publishedYear || '',
    narrator: narrators[0] || '',
    narrators: narrators.join(', '),
    asin: book.asin || '',
    isbn: book.isbn || ''
  }
}

/**
 * Remove leftovers of empty tokens from a rendered segment
 *
 * @param {string} segment
 * @returns {string}
 */
function cleanSegment(segment) {
  let cleaned = segment
  let previous
  do {
    previous = cleaned
    cleaned = cleaned
      .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, '') // Empty brackets
      .replace(/\s+([-_.,])(\s+[-_.,])+\s+/g, ' $1 ') // Separators left side by side, e.g. "a - - b"
      .replace(/\s+/g, ' ')
      .replace(/^[\s\-_,.]+/, '') // Leading separators and dots, which would hide the folder from scans
      .replace(/[\s\-_,]+$/, '') // Trailing separators, e.g. "Title - "
  } while (cleaned !== previous)
  return cleaned.trim()
}

/**
 * Render a template the way Sonarr/Radarr do: segments whose tokens are all empty are dropped
 * and leftovers of empty tokens are cleaned up, e.g. a book without series gives "Author/Title".
 *
 * @param {string} template
 * @param {Record<string, string>} values
 * @returns {string|null} relative POSIX path, or null if the title is empty once sanitized
 */
function renderPathTemplate(template, values) {
  if (!sanitizeFilename(cleanSegment(cleanTokenValue(values.title)))) return null

  const segments = []
  for (const templateSegment of template.split('/')) {
    let hasTokens = false
    let hasValue = false
    const rendered = templateSegment.replace(TOKEN_RE, (_, prefix, token, padding, suffix, defaultValue) => {
      hasTokens = true
      let value = cleanTokenValue(values[token]) || cleanTokenValue(defaultValue)
      if (padding && /^\d+(\.\d+)?$/.test(value)) value = value.replace(/^\d+/, (int) => int.padStart(padding.length, '0'))
      if (!value) return ''
      hasValue = true
      return `${prefix}${value}${suffix}`
    })
    if (hasTokens && !hasValue) continue

    const segment = sanitizeFilename(cleanSegment(rendered))
    if (segment) segments.push(segment)
  }
  return segments.join('/')
}

module.exports = {
  DEFAULT_BOOK_PATH_TEMPLATE,
  validatePathTemplate,
  getBookTemplateValues,
  renderPathTemplate
}
