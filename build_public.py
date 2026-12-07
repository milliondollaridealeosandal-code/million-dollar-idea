"""Build a complete static MDI site into public/ without copying secrets."""
from __future__ import annotations

from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / 'public'
# idea-validation.html stays local until the Worker has its Gemini key and Leo approves launch.
LOCAL_ONLY_PAGES = {'workspace-preview.html', 'idea-validation.html'}
# The glass workspace is switched off for now (kept in workspace-app/); keep its files off the live site.
HIDDEN_ASSETS = {'ws-boot.js', 'ws-app.js', 'ws-editor.js', 'ws-team.js', 'ws-glass.css', 'idea-validation.js', 'idea-validation.css'}
PAGE_FILES = sorted(path for path in ROOT.glob('*.html') if path.name not in LOCAL_ONLY_PAGES)
ASSET_SUFFIXES = {'.css', '.js', '.svg', '.pdf', '.txt', '.xml', '.png', '.ico', '.webmanifest'}
# Media and folders published by name (the build otherwise copies only top-level text assets).
PUBLISHED_FILES = ['relay-film.mp4', 'relay-film-poster.jpg', 'funding-swipe-reel.mp4', 'funding-swipe-poster.jpg', 'workspace-film.mp4', 'workspace-film-poster.jpg', 'social-preview.jpg']
PUBLISHED_DIRS = ['relay-screens']


class PageTitleParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.in_title = False
        self.title_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() == 'title':
            self.in_title = True

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == 'title':
            self.in_title = False

    def handle_data(self, data: str) -> None:
        if self.in_title:
            self.title_parts.append(data)


class AssetReferenceParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.references: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        for name, value in attrs:
            if name.lower() in {'href', 'src'} and value:
                self.references.append(value)


def main() -> None:
    PUBLIC.mkdir(exist_ok=True)
    for name in LOCAL_ONLY_PAGES | HIDDEN_ASSETS:
        (PUBLIC / name).unlink(missing_ok=True)
    sources = [*PAGE_FILES]
    sources.extend(path for path in ROOT.iterdir() if path.is_file() and path.suffix.lower() in ASSET_SUFFIXES and path.name not in HIDDEN_ASSETS)
    sources.extend(path for path in (ROOT / 'public').iterdir() if path.is_file() and path.name not in {'manus-routes.json', *LOCAL_ONLY_PAGES, *HIDDEN_ASSETS})
    copied: set[str] = set()
    for source in sources:
        relative = source.relative_to(ROOT)
        target = PUBLIC / relative.name
        if relative.suffix.lower() not in {'.html', '.css', '.js', '.svg', '.pdf', '.jpg', '.jpeg', '.png', '.webp', '.ico', '.woff', '.woff2', '.txt', '.xml', '.webmanifest'}:
            continue
        if source.resolve() == target.resolve():
            copied.add(target.name)
            continue
        shutil.copy2(source, target)
        copied.add(target.name)

    for name in PUBLISHED_FILES:
        if (ROOT / name).is_file():
            shutil.copy2(ROOT / name, PUBLIC / name)
            copied.add(name)
    for folder in PUBLISHED_DIRS:
        if (ROOT / folder).is_dir():
            shutil.copytree(ROOT / folder, PUBLIC / folder, dirs_exist_ok=True)

    routes = []
    for page in PAGE_FILES:
        if page.name.startswith('admin') or page.name == '404.html':
            continue
        parser = PageTitleParser()
        parser.feed(page.read_text(encoding='utf-8'))
        title = re.sub(r'\s+', ' ', ''.join(parser.title_parts)).strip() or page.stem.replace('-', ' ').title()
        route = '/' if page.name == 'index.html' else f'/{page.name}'
        routes.append({'path': route, 'title': title})
    routes.sort(key=lambda route: (route['path'] != '/', route['path']))
    (PUBLIC / 'manus-routes.json').write_text(json.dumps({'routes': routes}, indent=2) + '\n', encoding='utf-8')

    missing: list[str] = []
    css_re = re.compile(r'''url\(\s*["']?([^"')]+)''', re.IGNORECASE)
    js_re = re.compile(r'''(?:from\s*|import\s*\()\s*["']([^"']+)["']''')
    for name in sorted(copied):
        path = PUBLIC / name
        try:
            text = path.read_text(encoding='utf-8')
        except (UnicodeDecodeError, OSError):
            continue
        refs: list[str] = []
        if path.suffix == '.html':
            parser = AssetReferenceParser()
            parser.feed(text)
            refs = parser.references
        elif path.suffix == '.css': refs = css_re.findall(text)
        elif path.suffix == '.js': refs = js_re.findall(text)
        for raw in refs:
            ref = raw.strip()
            if not ref or ref.startswith(('#', '%23', 'data:', 'blob:', 'http:', 'https:', '//', 'mailto:', 'tel:', 'javascript:')) or ref.endswith('.d.ts'):
                continue
            ref_path = ref.split('?', 1)[0].split('#', 1)[0]
            if not ref_path:
                continue
            if ref_path == '/':
                ref_path = '/index.html'
            target = (PUBLIC / ref_path.lstrip('/')).resolve()
            if PUBLIC.resolve() not in target.parents or not target.exists():
                missing.append(f'{name} -> {ref}')
    if missing:
        raise SystemExit('Missing published dependencies:\n' + '\n'.join(missing))
    print(f'Built {len(PAGE_FILES)} routes and {len(copied)} frontend files in {PUBLIC}')


if __name__ == '__main__':
    main()
