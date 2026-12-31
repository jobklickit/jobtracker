// Anschreiben for digital submission (email attachment, StepStone, Indeed, upload portals).
// Layout follows DIN 5008 Form B, without the print-only parts (fold marks, return line).
// All text arrives as JSON strings via sys.inputs.data (see services.cover_letter_pdf), so nothing
// from the user or a job ad is ever read as Typst markup. Strings are only placed as text; never eval() them.
#let d = json(bytes(sys.inputs.data))
#let field(dict, key, default) = dict.at(key, default: default)

// Every field is optional, so older payloads keep rendering.
#let sender = field(d, "sender", (:))
#let sender-name = field(sender, "name", "")
#let sender-lines = field(sender, "lines", ())
#let recipient = field(d, "recipient", ())
#let date = field(d, "date", "")
#let subject = field(d, "subject", "")
#let salutation = field(d, "salutation", "")
#let paragraphs = field(d, "paragraphs", ())
#let closing = field(d, "closing", "Mit freundlichen Grüßen")
#let enclosures = field(d, "enclosures", ())

#let grey = luma(38%)
#let margin-top = 20mm

#set document(title: subject, author: sender-name)
#set page(
  paper: "a4",
  margin: (top: margin-top, bottom: 25mm, left: 25mm, right: 20mm),
  // Name and "Seite x von y" appear only when the letter runs past one page.
  footer: context {
    let total = counter(page).final().first()
    if total > 1 {
      set text(size: 8.5pt, fill: grey)
      sender-name
      h(1fr)
      [Seite #counter(page).get().first() von #total]
    }
  },
)
#set text(font: d.font, size: 11pt, lang: "de", region: "DE", hyphenate: false, ligatures: false)
#set par(leading: 0.65em, spacing: 1.2em)

// Email addresses and web links become clickable wherever they appear.
#show regex("[\w.+-]+@[\w-]+(\.[\w-]+)+"): it => link("mailto:" + it.text, it)
#show regex("https?://\S+"): it => link(it.text, it)

// Letterhead and recipient. The block ends where the DIN address field ends (90 mm from the top).
#block(height: 90mm - margin-top, width: 100%)[
  #align(left)[
    #if sender-name != "" [#text(size: 9pt, weight: "bold", tracking: -0.01em, sender-name) \ ]
    #if sender-lines.len() > 0 { text(size: 9pt, fill: grey, sender-lines.join(linebreak())) }
  ]
  // Recipient in the DIN 5008 Form B Anschriftzone, 85 mm wide.
  #place(top + left, dy: 55mm - margin-top, block(width: 85mm, recipient.join(linebreak())))
]

#align(right, date)
#v(0.6em)
#text(weight: "bold", subject)  // DIN 5008: no "Betreff:" label, bold, same size as body
#v(1.2em)

#if salutation != "" [#salutation #parbreak()]

#for p in paragraphs {
  p.join(linebreak())
  parbreak()
}

#if enclosures.len() > 0 {
  v(1.2em)
  text(weight: "bold")[Anlagen]
  linebreak()
  enclosures.join(linebreak())
}
