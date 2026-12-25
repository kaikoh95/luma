// @ts-check
// The colour of a Universe, for the circle's glow and its map. The first one is sea, which is Luma's own teal.
// web/universe.css holds the same values for the pages.
export const COLOURS = Object.freeze([
  {id: 'sea', label: 'Sea', light: '#087e71', dark: '#85e2c5'},
  {id: 'azure', label: 'Azure', light: '#2563c9', dark: '#7fb2ff'},
  {id: 'amber', label: 'Amber', light: '#a15c00', dark: '#f5b94a'},
  {id: 'ember', label: 'Ember', light: '#c2412d', dark: '#ff8f7a'},
  {id: 'lilac', label: 'Lilac', light: '#7a4fc4', dark: '#c3a2ff'},
  {id: 'rose', label: 'Rose', light: '#b8326f', dark: '#ff8fbd'}
])

/** @param {unknown} value a colour that is not known is read as sea */
export const colourOf = value => COLOURS.find(one => one.id === value)?.id ?? 'sea'

/**
 * One row of round buttons, as in a colour picker: a radio group in which each button has its colour's name.
 * @param {any} document @param {unknown} chosen
 */
export function colourRow(document, chosen) {
  const make = (tag, attrs) => {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
    return node
  }
  const set = make('fieldset', {class: 'universe-colours'})
  const legend = make('legend', {})
  legend.textContent = 'Colour'
  const row = make('div', {class: 'universe-swatches'})
  const radios = COLOURS.map(({id, label}) => {
    const attrs = {type: 'radio', name: 'universe-colour', class: 'universe-swatch', 'data-colour': id}
    const radio = make('input', {...attrs, 'aria-label': label, title: label})
    radio.checked = id === colourOf(chosen)
    return {id, radio}
  })
  row.append(...radios.map(one => one.radio))
  set.append(legend, row)
  return {element: set, value: () => radios.find(one => one.radio.checked)?.id ?? colourOf(chosen)}
}

/** @param {unknown[]} used the first colour that no Universe has, and sea where all are taken */
export const nextColour = used => COLOURS.find(one => !used.map(colourOf).includes(one.id))?.id ?? 'sea'
