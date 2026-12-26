// The mail of one invitation. Its words are fixed here: a caller supplies names, two addresses and a code.
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

// Control, line and direction characters can rearrange what a reader sees.
export const hidden = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu
export const shown = (name: string) => [...name.replace(hidden, "")].slice(0, 60).join("").trim()

export type Invitation = {
  inviter: { name: string; email: string }
  to: string
  code: string
  machines: string[]
  level: "off" | "view" | "edit"
  portal: string
}

const access = {
  off: "",
  view: " You can also read their notes, Universes and workflows.",
  edit: " You can also read and change their notes, Universes and workflows.",
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"

export function invitation(o: Invitation) {
  const name = shown(o.inviter.name) || o.inviter.email
  const machines = o.machines.map(shown).filter(Boolean).slice(0, 20)
  const who = `${name} (${o.inviter.email})`
  const first = machines.length ? `${who} invited you to use: ${machines.join(", ")}.` : `${who} invited you to Luma.`
  const body = first + access[o.level]
  const heading = `Join ${name} on Luma`
  const only = `Sign in with this email address: ${o.to}. The link works once, for 7 days, and only for this address.`
  const ignore = `If you do not know ${name}, ignore this email.`
  const link = `${o.portal}/workspace#join=${o.code}`
  const subject = `${name} invited you to Luma`
  const text = `${heading}

${body}

Join: ${link}

${only}

If the button does not work, open this link: ${link}

${ignore}
`
  const line = (words: string, size: number) =>
    `<p class="soft" style="margin:0 0 14px;color:#52625c;font-size:${size}px;line-height:${size + 8}px;">${words}</p>`
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escape(subject)}</title>
<style>
@media (prefers-color-scheme:dark) {
  .page { background-color:#111816 !important }
  .card { background-color:#1a2421 !important; border-color:#2f3d38 !important }
  .ink { color:#eef5f2 !important }
  .soft { color:#b6c6c0 !important }
  .button { background-color:#7fdcc0 !important; border-color:#7fdcc0 !important; color:#06231b !important }
}
</style>
</head>
<body class="page" style="margin:0;padding:24px 12px;background-color:#f3f6f4;font-family:${FONT};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;mso-hide:all;">${escape(first)}</div>
<table role="presentation" class="card" align="center" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width:480px;margin:0 auto;background-color:#ffffff;border:1px solid #dce4e0;border-radius:20px;">
<tr><td align="center" style="padding:32px 28px 26px;font-family:${FONT};overflow-wrap:anywhere;word-break:break-word;">
<img src="${escape(o.portal)}/icon-192.png" alt="Luma" width="48" height="48" style="display:block;width:48px;height:48px;margin:0 auto 18px;border:0;">
<h1 class="ink" style="margin:0 0 12px;color:#24332e;font-size:24px;line-height:30px;font-weight:700;">${escape(heading)}</h1>
${line(escape(body), 16)}
<p style="margin:24px 0;"><a class="button" href="${escape(link)}" style="display:inline-block;padding:13px 44px;background-color:#08745d;border:2px solid #08745d;border-radius:999px;color:#ffffff;font-size:17px;line-height:22px;font-weight:700;text-decoration:none;">Join</a></p>
${line(escape(only), 14)}
${line(`If the button does not work, open this link: <a class="ink" href="${escape(link)}" style="color:#24332e;">${escape(link)}</a>`, 13)}
${line(escape(ignore), 13)}
</td></tr>
</table>
</body>
</html>
`
  return { subject, html, text }
}
