#!/usr/bin/env python3
"""Generate deterministic test EPUBs for the foliate-js PoC.

Standard library only.

Layout (mirroring common Japanese EPUBs / the target devices):

    mimetype
    META-INF/container.xml
    item/content.opf
    item/xhtml/*.xhtml
    item/style/*.css
    item/image/*.png

Usage:
    python3 generate-test-books.py [output-dir]

The default output directory is ``test-books/`` next to this script.
Each generated file is printed with its SHA-256.
"""

from __future__ import annotations

import binascii
import hashlib
import struct
import sys
import uuid
import zipfile
import zlib
from pathlib import Path
from xml.sax.saxutils import escape

# Fixed timestamp so repeated runs produce byte-identical EPUBs.
ZIP_DATE = (1980, 1, 1, 0, 0, 0)
UUID_NAMESPACE = uuid.UUID("12345678-1234-5678-1234-567812345678")


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------

def book_uuid(name: str) -> str:
    return f"urn:uuid:{uuid.uuid5(UUID_NAMESPACE, 'epub-poc:' + name)}"


def xhtml(title: str, body: str, *, css: str | None = "../style/style.css",
          extra_head: str = "") -> str:
    css_link = f'<link rel="stylesheet" type="text/css" href="{css}"/>' if css else ""
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" '
        'xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="ja" lang="ja">\n'
        f"<head><title>{escape(title)}</title>{css_link}{extra_head}</head>\n"
        f"<body>\n{body}\n</body>\n</html>\n"
    )


def container_xml(opf_path: str = "item/content.opf") -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<container version="1.0" '
        'xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n'
        "  <rootfiles>\n"
        f'    <rootfile full-path="{opf_path}" '
        'media-type="application/oebps-package+xml"/>\n'
        "  </rootfiles>\n"
        "</container>\n"
    )


def opf(*, name: str, title: str, manifest: list[tuple[str, str, str, str]],
        spine: list[tuple[str, str]], progression: str,
        extra_metadata: str = "") -> str:
    """Build an OPF.

    manifest: list of (id, href, media-type, properties-or-"")
    spine:    list of (idref, properties-or-"")
    """
    manifest_xml = "\n".join(
        '    <item id="{id}" href="{href}" media-type="{mt}"{props}/>'.format(
            id=item_id, href=href, mt=media_type,
            props=f' properties="{props}"' if props else "",
        )
        for item_id, href, media_type, props in manifest
    )
    spine_xml = "\n".join(
        '    <itemref idref="{idref}"{props}/>'.format(
            idref=idref,
            props=f' properties="{props}"' if props else "",
        )
        for idref, props in spine
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" '
        'unique-identifier="book-id" xml:lang="ja">\n'
        '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
        f'    <dc:identifier id="book-id">{book_uuid(name)}</dc:identifier>\n'
        f"    <dc:title>{escape(title)}</dc:title>\n"
        "    <dc:language>ja</dc:language>\n"
        '    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>\n'
        f"{extra_metadata}"
        "  </metadata>\n"
        "  <manifest>\n"
        f"{manifest_xml}\n"
        "  </manifest>\n"
        f'  <spine page-progression-direction="{progression}">\n'
        f"{spine_xml}\n"
        "  </spine>\n"
        "</package>\n"
    )


def nav_xhtml(chapters: list[tuple[str, str]]) -> str:
    """chapters: list of (href, label) relative to item/xhtml/."""
    items = "\n".join(
        f'      <li><a href="{href}">{escape(label)}</a></li>'
        for href, label in chapters
    )
    body = (
        '<nav epub:type="toc" id="toc">\n'
        "  <h1>目次</h1>\n"
        "  <ol>\n"
        f"{items}\n"
        "  </ol>\n"
        "</nav>"
    )
    return xhtml("目次", body, css=None)


def write_epub(path: Path, files: dict[str, bytes | str]) -> None:
    """Write an EPUB: mimetype first and stored, everything else deflated."""
    with zipfile.ZipFile(path, "w") as zf:
        info = zipfile.ZipInfo("mimetype", date_time=ZIP_DATE)
        info.compress_type = zipfile.ZIP_STORED
        info.external_attr = 0o644 << 16
        zf.writestr(info, b"application/epub+zip")
        for arcname, data in files.items():
            if isinstance(data, str):
                data = data.encode("utf-8")
            info = zipfile.ZipInfo(arcname, date_time=ZIP_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, data, compresslevel=9)


def make_png(width: int, height: int, page: int) -> bytes:
    """A deterministic solid/striped PNG, generated with zlib only."""
    palette = [
        (200, 60, 60), (60, 160, 80), (60, 90, 200),
        (220, 160, 40), (150, 70, 190), (40, 170, 180),
        (230, 120, 160), (110, 110, 110),
    ]
    base = palette[(page - 1) % len(palette)]
    band_y0 = (page * 97) % max(1, height - 80)
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter type: none
        for x in range(width):
            if x < 12 or x >= width - 12 or y < 12 or y >= height - 12:
                rgb = (255, 255, 255)
            elif band_y0 <= y < band_y0 + 64:
                rgb = (255, 255, 255)
            elif (x // 48 + y // 48) % 2 == 0:
                rgb = base
            else:
                rgb = tuple(max(0, c - 45) for c in base)
            raw.extend(rgb)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data)) + tag + data
            + struct.pack(">I", binascii.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


# --------------------------------------------------------------------------
# Reflowable books (vertical / horizontal)
# --------------------------------------------------------------------------

RUBY_WORDS = [
    ("探偵", "たんてい"), ("科学", "かがく"), ("実験", "じっけん"),
    ("観察", "かんさつ"), ("仮説", "かせつ"), ("検証", "けんしょう"),
]


def marker_lines(start: int, count: int, flavour: str) -> str:
    """Numbered lines L0001... so dropped/duplicated text is detectable."""
    paragraphs = []
    for i in range(start, start + count):
        marker = f"L{i:04d}"
        if i % 10 == 0:
            word, reading = RUBY_WORDS[(i // 10) % len(RUBY_WORDS)]
            ruby = f"<ruby>{word}<rt>{reading}</rt></ruby>"
            text = f"{flavour}の検証行です。{ruby}の読みを確認しながら、行の欠落がないか数えます。"
        else:
            text = (
                f"{flavour}の検証行です。ページを送っても、この行が"
                "欠けたり重なったりしないことを確認するための文章です。"
            )
        paragraphs.append(f'<p><span class="marker">{marker}</span> {text}</p>')
    return "\n".join(paragraphs)


def reflowable_book(*, name: str, title: str, progression: str,
                    writing_mode: str, flavour: str,
                    chapters: int = 3, lines_per_chapter: int = 300) -> dict:
    css = (
        "html {\n"
        f"  writing-mode: {writing_mode};\n"
        f"  -epub-writing-mode: {writing_mode};\n"
        "}\n"
        "body { line-height: 1.8; margin: 1em; }\n"
        ".marker { font-family: monospace; font-weight: bold; }\n"
        "rt { font-size: 0.55em; }\n"
    )
    files: dict[str, bytes | str] = {
        "META-INF/container.xml": container_xml(),
        "item/style/style.css": css,
    }
    manifest: list[tuple[str, str, str, str]] = [
        ("nav", "xhtml/nav.xhtml", "application/xhtml+xml", "nav"),
        ("style", "style/style.css", "text/css", ""),
    ]
    spine: list[tuple[str, str]] = []
    nav_entries: list[tuple[str, str]] = []
    for chapter in range(1, chapters + 1):
        href = f"xhtml/chapter{chapter:02d}.xhtml"
        label = f"第{chapter}章"
        start = (chapter - 1) * lines_per_chapter + 1
        body = (
            f"<h1>{label} {escape(flavour)}</h1>\n"
            + marker_lines(start, lines_per_chapter, flavour)
        )
        files[f"item/{href}"] = xhtml(f"{label} {title}", body)
        manifest.append((f"chapter{chapter:02d}", href,
                         "application/xhtml+xml", ""))
        spine.append((f"chapter{chapter:02d}", ""))
        nav_entries.append((f"chapter{chapter:02d}.xhtml", label))
    files["item/xhtml/nav.xhtml"] = nav_xhtml(nav_entries)
    # OPF goes last in the dict; zip order is not significant beyond mimetype.
    files["item/content.opf"] = opf(
        name=name, title=title, manifest=manifest, spine=spine,
        progression=progression,
    )
    # Keep a stable, readable entry order: container, opf, nav, chapters, css.
    ordered = {"META-INF/container.xml": files.pop("META-INF/container.xml"),
               "item/content.opf": files.pop("item/content.opf")}
    ordered.update(sorted(files.items()))
    return ordered


# --------------------------------------------------------------------------
# Fixed-layout RTL book (SVG-wrapped image pages)
# --------------------------------------------------------------------------

def fixed_rtl_book(pages: int = 6, width: int = 600, height: int = 800) -> dict:
    css = (
        "html, body { margin: 0; padding: 0; }\n"
        "svg { display: block; width: 100vw; height: 100vh; }\n"
    )
    files: dict[str, bytes | str] = {
        "META-INF/container.xml": container_xml(),
        "item/style/style.css": css,
    }
    manifest: list[tuple[str, str, str, str]] = [
        ("nav", "xhtml/nav.xhtml", "application/xhtml+xml", "nav"),
        ("style", "style/style.css", "text/css", ""),
    ]
    spine: list[tuple[str, str]] = []
    nav_entries: list[tuple[str, str]] = []
    for page in range(1, pages + 1):
        image_href = f"image/page{page:03d}.png"
        files[f"item/{image_href}"] = make_png(width, height, page)
        manifest.append((
            f"image{page:03d}", image_href, "image/png",
            "cover-image" if page == 1 else "",
        ))
        # RTL spread: first page stands alone on the right, then pairs
        # run left/right as the book opens right-to-left.
        spread = "page-spread-right" if page % 2 == 1 else "page-spread-left"
        body = (
            f'<div class="page" id="page{page:03d}">\n'
            f'<svg xmlns="http://www.w3.org/2000/svg" '
            f'xmlns:xlink="http://www.w3.org/1999/xlink" '
            f'viewBox="0 0 {width} {height}" '
            f'width="{width}" height="{height}">\n'
            f"<title>PAGE {page:03d}</title>\n"
            f'<image width="{width}" height="{height}" '
            f'href="../image/page{page:03d}.png" '
            f'xlink:href="../image/page{page:03d}.png"/>\n'
            f'<text x="30" y="60" font-size="42" fill="#ffffff">'
            f"PAGE {page:03d}</text>\n"
            "</svg>\n</div>"
        )
        href = f"xhtml/page{page:03d}.xhtml"
        files[f"item/{href}"] = xhtml(
            f"PAGE {page:03d}", body,
            extra_head=(
                f'<meta name="viewport" '
                f'content="width={width}, height={height}"/>'
            ),
        )
        manifest.append((f"page{page:03d}", href,
                         "application/xhtml+xml", "svg"))
        spine.append((f"page{page:03d}",
                      f"rendition:layout-pre-paginated {spread}"))
        nav_entries.append((f"page{page:03d}.xhtml", f"PAGE {page:03d}"))
    files["item/xhtml/nav.xhtml"] = nav_xhtml(nav_entries)
    extra_metadata = (
        '    <meta property="rendition:layout">pre-paginated</meta>\n'
        '    <meta property="rendition:spread">landscape</meta>\n'
        '    <meta property="rendition:orientation">auto</meta>\n'
    )
    files["item/content.opf"] = opf(
        name="fixed-rtl", title="固定レイアウト右開きテスト",
        manifest=manifest, spine=spine, progression="rtl",
        extra_metadata=extra_metadata,
    )
    ordered = {"META-INF/container.xml": files.pop("META-INF/container.xml"),
               "item/content.opf": files.pop("item/content.opf")}
    ordered.update(sorted(files.items()))
    return ordered


# --------------------------------------------------------------------------
# Malicious book (sanitizer / sandbox verification)
# --------------------------------------------------------------------------

def malicious_book() -> dict:
    css = "body { line-height: 1.8; margin: 1em; }\n"
    # Every payload either sets window.__pocPwned or tries to reach
    # example.invalid (a reserved, non-resolving domain), so a test can
    # detect execution without any real external traffic.
    body = """<h1>悪意ある章（遮断検証用）</h1>
<p>SAFE-CONTENT この本文と<ruby>探偵<rt>たんてい</rt></ruby>のルビは残るはずです。</p>
<p><img src="../image/safe.png" alt="safe image"
        onerror="window.__pocPwned='onerror';fetch('https://example.invalid/onerror')"/></p>
<script>window.__pocPwned = 'script'; fetch('https://example.invalid/script');</script>
<script src="https://example.invalid/evil.js"></script>
<p><a href="javascript:window.__pocPwned='javascript-url'">script-scheme link</a></p>
<p><a href="data:text/html,&lt;script&gt;window.__pocPwned='data-url'&lt;/script&gt;">data-scheme link</a></p>
<iframe src="https://example.invalid/frame"></iframe>
<form action="https://example.invalid/submit" method="post">
  <input type="text" name="q" value="poc"/>
  <input type="submit" value="send"/>
</form>
<object data="https://example.invalid/object"></object>
<embed src="https://example.invalid/embed"/>
<div onclick="window.__pocPwned='onclick'">click handler</div>
<p>SAFE-END</p>"""
    chapter = xhtml(
        "悪意ある章", body,
        extra_head=(
            '<meta http-equiv="refresh" '
            'content="0;url=https://example.invalid/refresh"/>'
            '<base href="https://example.invalid/"/>'
        ),
    )
    files: dict[str, bytes | str] = {
        "META-INF/container.xml": container_xml(),
        "item/style/style.css": css,
        "item/image/safe.png": make_png(120, 80, 2),
        "item/xhtml/chapter01.xhtml": chapter,
        "item/xhtml/nav.xhtml": nav_xhtml([("chapter01.xhtml", "悪意ある章")]),
    }
    manifest = [
        ("nav", "xhtml/nav.xhtml", "application/xhtml+xml", "nav"),
        ("style", "style/style.css", "text/css", ""),
        ("safe-image", "image/safe.png", "image/png", ""),
        ("chapter01", "xhtml/chapter01.xhtml",
         "application/xhtml+xml", "scripted"),
    ]
    files["item/content.opf"] = opf(
        name="malicious", title="悪意あるEPUBテスト",
        manifest=manifest, spine=[("chapter01", "")], progression="ltr",
    )
    ordered = {"META-INF/container.xml": files.pop("META-INF/container.xml"),
               "item/content.opf": files.pop("item/content.opf")}
    ordered.update(sorted(files.items()))
    return ordered


# --------------------------------------------------------------------------
# Broken book (container points at a missing OPF)
# --------------------------------------------------------------------------

def broken_book() -> dict:
    orphan = xhtml(
        "孤立した章",
        "<h1>BROKEN</h1><p>OPFが欠落しているため開けないはずです。</p>",
        css=None,
    )
    return {
        # container.xml declares item/content.opf, but it is deliberately
        # not included in the archive.
        "META-INF/container.xml": container_xml("item/content.opf"),
        "item/xhtml/orphan.xhtml": orphan,
    }


# --------------------------------------------------------------------------

BOOKS = {
    "vertical.epub": lambda: reflowable_book(
        name="vertical", title="縦書き右開きテスト",
        progression="rtl", writing_mode="vertical-rl", flavour="縦書き",
    ),
    "horizontal.epub": lambda: reflowable_book(
        name="horizontal", title="横書き左開きテスト",
        progression="ltr", writing_mode="horizontal-tb", flavour="横書き",
    ),
    "fixed-rtl.epub": fixed_rtl_book,
    "malicious.epub": malicious_book,
    "broken.epub": broken_book,
}


def main(argv: list[str]) -> int:
    out_dir = Path(argv[1]) if len(argv) > 1 else Path(__file__).parent / "test-books"
    out_dir.mkdir(parents=True, exist_ok=True)
    for filename, build in BOOKS.items():
        path = out_dir / filename
        write_epub(path, build())
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        print(f"{digest}  {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
