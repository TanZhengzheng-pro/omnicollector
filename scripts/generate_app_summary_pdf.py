#!/opt/homebrew/bin/python3
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from typing import Iterable, Sequence


REPO_ROOT = Path(__file__).resolve().parents[1]
LOCAL_DEPS = REPO_ROOT / ".tmp_pydeps"
if LOCAL_DEPS.exists():
    sys.path.insert(0, str(LOCAL_DEPS))

from pypdf import PdfReader
import pypdfium2 as pdfium
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import landscape, letter
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas


PAGE_SIZE = landscape(letter)
PAGE_WIDTH, PAGE_HEIGHT = PAGE_SIZE


TITLE = "OmniCollector App Summary"
WHAT_IT_IS = (
    "OmniCollector is a local-first React + Vite app for importing, classifying, "
    "organizing, and querying saved knowledge assets from video links and CSV files. "
    "It turns mixed-media saves into a personal knowledge base with actions, paths, "
    "dashboards, and local Q&A."
)
WHO_ITS_FOR = (
    "Primary persona: a self-directed learner or content curator who saves material "
    "from Bilibili, YouTube, Xiaohongshu, and local CSV exports, then wants to reuse it "
    "as a structured personal knowledge library."
)
FEATURES = [
    "Import single links, CSV batches, and Xiaohongshu-oriented files into one library.",
    "Analyze content with cloud BigModel calls or local Ollama models.",
    "Organize items into paths such as Snack, Inspire, Explore, Train, Study, and Library.",
    "Edit records in a table library with custom columns, bulk actions, export, and snapshots.",
    "See dashboard views for category mix, platform mix, tag cloud, growth, and action-ready items.",
    "Load local CSV folders or snapshot files through a Web Worker to keep the UI responsive.",
    "Ask filtered questions over indexed chunks and get cited answers from the local knowledge base.",
]
ARCHITECTURE = [
    "UI: index.tsx mounts App.tsx, which switches between Dashboard, Library, Import, Local Read, and Q&A panels.",
    "Ingest flow: ImportTool sends link or CSV content to geminiService or ollamaService and maps results into Bookmark records.",
    "Storage: bookmarkStore persists bookmarks, sources, retrieval jobs, and retrieval chunks in IndexedDB (omni-bookmark-store).",
    "Retrieval flow: retrievalService scores chunk/token overlap, then knowledgeQaService builds context and asks a local Ollama model for cited answers.",
    "Local file flow: LocalReadPanel calls localCsvWorkerClient, and workers/localCsv.worker.ts parses CSVs off the main thread.",
    "Dev server glue: vite.config.ts adds proxy and image middleware for BigModel, Ollama, and cover/image fetches.",
]
RUN_STEPS = [
    "Install dependencies: npm install",
    "Add VITE_BIGMODEL_API_KEY to .env.local",
    "Start the app: npm run dev",
    "Optional local mode: run ollama serve and provide an Ollama model; full install/setup steps are Not found in repo.",
]
NOT_FOUND = [
    "Production backend implementation for /api/bigmodel or /api/ollama endpoints: Not found in repo.",
    "Deployment/runbook beyond local Vite usage: Not found in repo.",
]
EVIDENCE = (
    "Repo evidence used: README.md, package.json, index.tsx, App.tsx, components/*, "
    "services/*, workers/localCsv.worker.ts, vite.config.ts."
)


def wrap_text(text: str, font_name: str, font_size: float, width: float) -> list[str]:
    words = text.split()
    lines: list[str] = []
    current = ""
    for word in words:
        candidate = word if not current else f"{current} {word}"
        if stringWidth(candidate, font_name, font_size) <= width:
            current = candidate
            continue
        if current:
            lines.append(current)
        current = word
    if current:
        lines.append(current)
    return lines


def draw_wrapped_lines(
    c: canvas.Canvas,
    text: str,
    x: float,
    y: float,
    width: float,
    font_name: str,
    font_size: float,
    line_height: float,
    color: HexColor,
) -> float:
    c.setFillColor(color)
    c.setFont(font_name, font_size)
    cursor = y
    for line in wrap_text(text, font_name, font_size, width):
        c.drawString(x, cursor, line)
        cursor -= line_height
    return cursor


def draw_section_title(c: canvas.Canvas, title: str, x: float, y: float) -> float:
    c.setFillColor(HexColor("#16324F"))
    c.setFont("Helvetica-Bold", 10.4)
    c.drawString(x, y, title.upper())
    c.setStrokeColor(HexColor("#9DB4C9"))
    c.setLineWidth(1)
    c.line(x, y - 4, x + 150, y - 4)
    return y - 16


def draw_bullets(
    c: canvas.Canvas,
    items: Sequence[str],
    x: float,
    y: float,
    width: float,
    font_size: float = 8.6,
    line_height: float = 10.4,
    gap: float = 3.0,
) -> float:
    c.setFont("Helvetica", font_size)
    c.setFillColor(HexColor("#1E2430"))
    bullet_width = 10
    text_width = width - bullet_width
    cursor = y
    for item in items:
        lines = wrap_text(item, "Helvetica", font_size, text_width)
        for idx, line in enumerate(lines):
            if idx == 0:
                c.drawString(x, cursor, "-")
                c.drawString(x + bullet_width, cursor, line)
            else:
                c.drawString(x + bullet_width, cursor, line)
            cursor -= line_height
        cursor -= gap
    return cursor


def ensure_parent(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)


def render_preview(pdf_path: Path, png_path: Path) -> None:
    ensure_parent(png_path)
    document = pdfium.PdfDocument(str(pdf_path))
    try:
        page = document[0]
        image = page.render(scale=2.0).to_pil()
        image.save(str(png_path))
    finally:
        document.close()


def validate_single_page(pdf_path: Path) -> None:
    reader = PdfReader(str(pdf_path))
    if len(reader.pages) != 1:
        raise RuntimeError(f"Expected exactly 1 page, found {len(reader.pages)}.")


def generate_pdf(output_path: Path, preview_path: Path) -> None:
    ensure_parent(output_path)
    c = canvas.Canvas(str(output_path), pagesize=PAGE_SIZE)
    c.setTitle(TITLE)
    c.setAuthor("Codex")
    c.setSubject("One-page repository summary")

    bg = HexColor("#F7F4ED")
    ink = HexColor("#1E2430")
    muted = HexColor("#5A6675")
    accent = HexColor("#D9E6F2")
    accent_dark = HexColor("#16324F")

    c.setFillColor(bg)
    c.rect(0, 0, PAGE_WIDTH, PAGE_HEIGHT, stroke=0, fill=1)

    margin_x = 28
    top_margin = PAGE_HEIGHT - 26
    bottom_margin = 24
    header_height = 88

    c.setFillColor(accent)
    c.roundRect(margin_x, top_margin - header_height, PAGE_WIDTH - margin_x * 2, header_height, 18, stroke=0, fill=1)

    label_text = "WHAT IT IS"
    label_x = PAGE_WIDTH - margin_x - 114
    label_y = top_margin - 25
    c.setFillColor(HexColor("#EAF1F7"))
    c.roundRect(label_x, label_y - 10, 96, 20, 10, stroke=0, fill=1)
    c.setFillColor(accent_dark)
    c.setFont("Helvetica-Bold", 9)
    c.drawCentredString(label_x + 48, label_y - 3, label_text)

    c.setFillColor(accent_dark)
    c.setFont("Helvetica-Bold", 22)
    c.drawString(margin_x + 16, top_margin - 28, TITLE)

    c.setFillColor(ink)
    c.setFont("Helvetica", 9.2)
    subtitle_width = PAGE_WIDTH - margin_x * 2 - 32
    subtitle_y = top_margin - 47
    for line in wrap_text(WHAT_IT_IS, "Helvetica", 9.2, subtitle_width):
        c.drawString(margin_x + 16, subtitle_y, line)
        subtitle_y -= 11

    content_top = top_margin - header_height - 16
    gap = 18
    column_width = (PAGE_WIDTH - margin_x * 2 - gap) / 2
    left_x = margin_x
    right_x = margin_x + column_width + gap

    left_y = content_top
    left_y = draw_section_title(c, "Who it's for", left_x, left_y)
    left_y = draw_wrapped_lines(c, WHO_ITS_FOR, left_x, left_y, column_width, "Helvetica", 8.8, 10.5, ink)
    left_y -= 8
    left_y = draw_section_title(c, "What it does", left_x, left_y)
    left_y = draw_bullets(c, FEATURES, left_x, left_y, column_width, font_size=8.5, line_height=10.1, gap=2.8)

    right_y = content_top
    right_y = draw_section_title(c, "How it works", right_x, right_y)
    right_y = draw_bullets(c, ARCHITECTURE, right_x, right_y, column_width, font_size=8.35, line_height=9.9, gap=2.6)
    right_y -= 3
    right_y = draw_section_title(c, "How to run", right_x, right_y)
    right_y = draw_bullets(c, RUN_STEPS, right_x, right_y, column_width, font_size=8.5, line_height=10.0, gap=2.6)
    right_y -= 3
    right_y = draw_section_title(c, "Not found in repo", right_x, right_y)
    right_y = draw_bullets(c, NOT_FOUND, right_x, right_y, column_width, font_size=8.35, line_height=9.8, gap=2.6)

    footer_y = bottom_margin + 8
    c.setStrokeColor(HexColor("#C7D4E0"))
    c.setLineWidth(0.8)
    c.line(margin_x, footer_y + 10, PAGE_WIDTH - margin_x, footer_y + 10)
    c.setFillColor(muted)
    c.setFont("Helvetica", 6.9)
    for idx, line in enumerate(wrap_text(EVIDENCE, "Helvetica", 6.9, PAGE_WIDTH - margin_x * 2)):
        c.drawString(margin_x, footer_y - idx * 8, line)

    if min(left_y, right_y) < footer_y + 16:
        raise RuntimeError("Layout overflow detected; content dropped below safe footer space.")

    c.showPage()
    c.save()

    validate_single_page(output_path)
    render_preview(output_path, preview_path)


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate a one-page PDF summary for the app.")
    parser.add_argument(
        "--output",
        default=str(REPO_ROOT / "output" / "pdf" / "omnicollector-app-summary.pdf"),
        help="Output PDF path.",
    )
    parser.add_argument(
        "--preview",
        default=str(REPO_ROOT / "tmp" / "pdfs" / "omnicollector-app-summary-page-1.png"),
        help="Rendered preview PNG path.",
    )
    args = parser.parse_args()

    output_path = Path(args.output).resolve()
    preview_path = Path(args.preview).resolve()
    generate_pdf(output_path, preview_path)
    print(output_path)
    print(preview_path)


if __name__ == "__main__":
    main()
