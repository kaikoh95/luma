// The most one request between a page, the hub and the portal holds. Before a sign-in or a pairing it is much less.
export const requestBytes=550_000
// The same request sealed for the relay. The portal hands a coordinator at most 1 MiB at a time, so more would not
// arrive.
export const boxChars=760_000
export const tooMuch='This is too much to send at once. Send fewer or smaller things.'
