// Lebenslauf for one job (see services/cv.py cv_pdf). All text arrives as JSON strings via sys.inputs.data, so
// nothing from the profile is ever read as Typst markup. Strings are only placed as text; never eval() them.
// Layouts: klassisch (serif, quiet rules), modern (sans, accent rule), kompakt (sans, small and dense).
// length 1 tightens type and spacing so the CV aims for one page.
#let d = json(bytes(sys.inputs.data))
#let field(dict, key, default) = dict.at(key, default: default)

#let layout = field(d, "layout", "klassisch")
#let one-page = field(d, "length", 1) == 1
#let h = field(d, "headings", (:))
#let grey = luma(36%)
#let accent = if layout == "modern" { rgb("#5f7a00") } else if layout == "klassisch" { luma(20%) } else { luma(10%) }
#let size = if layout == "kompakt" { 9pt } else if one-page { 10pt } else { 10.5pt }
#let gap = if layout == "kompakt" { 0.5em } else if one-page { 0.7em } else { 0.95em }

#set document(title: field(d, "name", "Lebenslauf"), author: field(d, "name", ""))
#set page(paper: "a4", margin: if layout == "kompakt" { 14mm } else { (x: 20mm, y: 18mm) })
#set text(
  font: if layout == "klassisch" { "Libertinus Serif" } else { "Liberation Sans" },
  size: size,
  lang: field(d, "lang", "de"),
  hyphenate: false,
)
#set par(leading: 0.55em, spacing: 0.6em)

#show regex("[\w.+-]+@[\w-]+(\.[\w-]+)+"): it => link("mailto:" + it.text, it)
#show regex("https?://\S+"): it => link(it.text, it)

#let heading-text(title) = {
  v(gap)
  if layout == "modern" {
    text(weight: "bold", size: size * 1.15, fill: accent, title)
  } else {
    text(weight: "bold", size: size * 0.9, tracking: 0.08em, fill: grey, upper(title))
  }
  v(-0.4em)
  line(length: 100%, stroke: 0.5pt + luma(85%))
  v(-0.2em)
}

#let entry(e) = grid(
  columns: (if layout == "kompakt" { 22mm } else { 28mm }, 1fr),
  column-gutter: 4mm,
  text(size: size * 0.9, fill: grey, field(e, "when", "")),
  {
    text(weight: "bold", field(e, "title", ""))
    if field(e, "org", "") != "" {
      linebreak()
      field(e, "org", "")
    }
    if field(e, "description", "") != "" {
      linebreak()
      field(e, "description", "")
    }
  },
)

// Head: name and title line left, contacts right.
#grid(
  columns: (1fr, auto),
  column-gutter: 8mm,
  align: (left + bottom, right + bottom),
  {
    text(font: "Liberation Sans", size: size * 2.3, weight: "bold", field(d, "name", ""))
    if field(d, "headline", "") != "" {
      linebreak()
      text(font: "Liberation Sans", size: size * 0.95, fill: grey, field(d, "headline", ""))
    }
  },
  text(font: "Liberation Sans", size: size * 0.85, fill: grey, field(d, "contacts", ()).join(linebreak())),
)
#v(-0.3em)
#line(length: 100%, stroke: (if layout == "modern" { 3pt } else { 1.5pt }) + accent)

#if field(d, "summary", "") != "" {
  heading-text(field(h, "summary", "Kurzprofil"))
  field(d, "summary", "")
}

#for (key, title) in (("experience", "Erfahrung"), ("education", "Ausbildung")) {
  let entries = field(d, key, ())
  if entries.len() > 0 {
    heading-text(field(h, key, title))
    for e in entries {
      entry(e)
      v(0.2em)
    }
  }
}

#if field(d, "skills", ()).len() > 0 {
  heading-text(field(h, "skills", "Skills"))
  field(d, "skills", ()).join(", ")
}
#if field(d, "languages", ()).len() > 0 {
  heading-text(field(h, "languages", "Sprachen"))
  field(d, "languages", ()).join(", ")
}
