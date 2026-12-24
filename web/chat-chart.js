// @ts-check
// Contract 5.15, 3: a line or a bar chart of a PRESENTATION, in SVG. It reads the value and draws: no listener, no
// request. Every mark names its row and column and says its value in words, so the chart and the table can be held
// against each other. A value that is not known is a question mark and never a point at zero.
const SVG = 'http://www.w3.org/2000/svg'
const WIDTH = 640
const HEIGHT = 240
const PLOT = {left: 64, right: 628, top: 14, bottom: 206}
// Today's chart colour first (web/usage-chart.css). A line of a later series is dashed as well.
const COLOURS = ['var(--chart-bar, #238876)', '#b4610a', '#4663a8', '#8a4391', '#6b7280', '#a3324a']
const DASHES = ['', '6 4', '2 3', '8 3 2 3']

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?Z?)?)?)?$/
const QUARTER = /^(?:Q([1-4])[ -](\d{4})|(\d{4})[ -]Q([1-4]))$/i
const MONTH = /^([A-Za-z]{3,9})\.? (\d{4})$/

/** The time that a cell names, in milliseconds of UTC, or null where it names none. @param {unknown} text */
export function timeOf(text) {
  if (typeof text !== 'string') return null
  const cell = text.trim()
  const date = DATE.exec(cell)
  if (date) {
    const [year, month = 1, day = 1, hour = 0, minute = 0, second = 0] = date
      .slice(1)
      .map(part => (part === undefined ? undefined : Number(part)))
    if (year === undefined) return null
    const time = Date.UTC(year, month - 1, day, hour, minute, second)
    // A month 13 or a day 32 would roll over into another date.
    return new Date(time).getUTCMonth() === month - 1 && new Date(time).getUTCDate() === day ? time : null
  }
  const quarter = QUARTER.exec(cell)
  if (quarter) return Date.UTC(Number(quarter[2] ?? quarter[3]), (Number(quarter[1] ?? quarter[4]) - 1) * 3, 1)
  const named = MONTH.exec(cell)
  const month = named ? MONTHS.indexOf(named[1].slice(0, 3).toLowerCase()) : -1
  return named && month >= 0 ? Date.UTC(Number(named[2]), month, 1) : null
}

/** What a cell shows, in the chart and in the table alike. @param {string | number | null} cell */
export const cellText = cell => (cell === null ? 'Unknown' : String(cell))

const round = value => Number(value.toFixed(2))

/** @returns {any} */
function node(document, tag, attributes = {}, text) {
  const made = document.createElementNS(SVG, tag)
  for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, String(value))
  if (text !== undefined) made.textContent = text
  return made
}

// One drawing for the number columns of one unit: two units never share an axis.
function panel(document, {component, title, columns, rows}, unit, series) {
  const bar = component === 'bar'
  const names = series.map(index => columns[index].name)
  const svg = node(document, 'svg', {viewBox: `0 0 ${WIDTH} ${HEIGHT}`, width: '100%', role: 'img'})
  const what = `${bar ? 'Bar' : 'Line'} chart${title ? ` of ${title}` : ''}: ${names.join(', ')} in ${unit}`
  svg.setAttribute('aria-label', `${what}, by ${columns[0].name}. The table holds the same values.`)

  const known = rows.flatMap(row => series.map(index => row[index])).filter(value => value !== null)
  let low = Math.min(...known, ...(bar ? [0] : []))
  let high = Math.max(...known, ...(bar ? [0] : []))
  if (!known.length) [low, high] = [0, 1]
  else if (low === high) [low, high] = bar ? [Math.min(low, 0), Math.max(high, 1)] : [low - 1, high + 1]
  const y = value => round(PLOT.top + ((high - value) / (high - low)) * (PLOT.bottom - PLOT.top))
  const floor = bar ? y(0) : PLOT.bottom

  // A cell that names no time is NaN here, and then the points stand in their order.
  const times = rows.map(row => timeOf(row[0]) ?? Number.NaN)
  const [first, last] = [Math.min(...times), Math.max(...times)]
  const timed = !bar && last > first
  const band = (PLOT.right - PLOT.left) / Math.max(rows.length, 1)
  const x = row => {
    if (bar) return round(PLOT.left + band * (row + 0.5))
    if (timed) return round(PLOT.left + ((times[row] - first) / (last - first)) * (PLOT.right - PLOT.left))
    return round(rows.length > 1 ? PLOT.left + (row / (rows.length - 1)) * (PLOT.right - PLOT.left) : WIDTH / 2)
  }

  const axis = {stroke: 'currentColor', 'stroke-opacity': 0.35, 'stroke-width': 1}
  svg.append(
    node(document, 'line', {x1: PLOT.left, x2: PLOT.left, y1: PLOT.top, y2: PLOT.bottom, ...axis}),
    node(document, 'line', {x1: PLOT.left, x2: PLOT.right, y1: floor, y2: floor, ...axis})
  )
  const label = {fill: 'currentColor', 'font-size': 12, 'aria-hidden': 'true'}
  const scale = value => `${Number(value.toPrecision(6))} ${unit}`
  svg.append(
    node(document, 'text', {x: PLOT.left - 6, y: PLOT.top + 4, 'text-anchor': 'end', ...label}, scale(high)),
    node(document, 'text', {x: PLOT.left - 6, y: PLOT.bottom, 'text-anchor': 'end', ...label}, scale(low))
  )
  const ends = rows.length > 8 ? [0, rows.length - 1] : rows.map((_, row) => row)
  for (const row of ends) {
    const anchor = bar || (row > 0 && row < rows.length - 1) ? 'middle' : row ? 'end' : 'start'
    svg.append(
      node(document, 'text', {x: x(row), y: HEIGHT - 8, 'text-anchor': anchor, ...label}, cellText(rows[row][0]))
    )
  }

  series.forEach((column, place) => {
    const colour = COLOURS[place % COLOURS.length]
    const mark = (made, row) => {
      made.dataset.row = String(row)
      made.dataset.column = String(column)
      const value = rows[row][column]
      const said = value === null ? 'Unknown' : `${value} ${unit}`
      made.append(node(document, 'title', {}, `${cellText(rows[row][0])}, ${columns[column].name}: ${said}`))
      svg.append(made)
    }
    const width = (band * 0.8) / series.length
    let path = '',
      pen = 'M'
    rows.forEach((cells, row) => {
      const value = cells[column]
      const at = bar ? round(x(row) - band * 0.4 + width * (place + 0.5)) : x(row)
      if (value === null) {
        pen = 'M'
        return mark(node(document, 'text', {x: at, y: floor - 4, 'text-anchor': 'middle', fill: colour}, '?'), row)
      }
      if (bar) {
        const top = Math.min(y(value), floor)
        const height = Math.max(Math.abs(y(value) - floor), 1)
        return mark(
          node(document, 'rect', {x: round(at - width / 2), y: top, width: round(width), height, fill: colour}),
          row
        )
      }
      path += `${pen}${at} ${y(value)}`
      pen = 'L'
      mark(node(document, 'circle', {cx: at, cy: y(value), r: 3.5, fill: colour}), row)
    })
    if (path) {
      const line = {d: path, fill: 'none', stroke: colour, 'stroke-width': 2, 'stroke-linejoin': 'round'}
      svg.append(
        node(
          document,
          'path',
          DASHES[place % DASHES.length] ? {...line, 'stroke-dasharray': DASHES[place % DASHES.length]} : line
        )
      )
    }
  })

  if (series.length < 2) return [svg]
  const legend = document.createElement('ul')
  legend.className = 'luma-chart-legend'
  series.forEach((column, place) => {
    const item = document.createElement('li')
    const swatch = node(document, 'svg', {viewBox: '0 0 12 12', width: 12, height: 12, 'aria-hidden': 'true'})
    swatch.append(node(document, 'rect', {width: 12, height: 12, fill: COLOURS[place % COLOURS.length]}))
    item.append(swatch, ` ${columns[column].name}`)
    legend.append(item)
  })
  return [svg, legend]
}

/**
 * The chart of a valid PRESENTATION whose component is line or bar.
 * @param {Document} document
 * @param {any} presentation
 */
export function drawChart(document, presentation) {
  const root = document.createElement('div')
  root.className = 'luma-chart'
  const units = new Map()
  presentation.columns.forEach((column, index) => {
    if (column.type !== 'number' || index === 0) return
    units.set(column.unit, [...(units.get(column.unit) ?? []), index])
  })
  for (const [unit, series] of units) root.append(...panel(document, presentation, unit, series))
  return root
}
