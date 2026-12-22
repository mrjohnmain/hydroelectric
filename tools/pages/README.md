# Page generators

The static pages (`index.html`, `guide/`, `about/`, `science/`) are written by these scripts so the header, footer
and shared wording stay identical everywhere.

```
npm run pages        # regenerate the four pages in place
```

- `common.py` – shared header, footer and page shell
- `pages1.py` – home, guide and about pages (and the `write()` helper)
- `pages2.py` – the science page; run this one, it imports the others

Edit the Python, run `npm run pages`, and commit the regenerated HTML. A unit test (`test/pages.test.ts`) fails if the committed
HTML has drifted from what the generators produce, so do not hand-edit the generated files.
Numbers that come from the game data (such as the level count) are written as `%LEVEL_COUNT%`; the build fills them in.
The game page `play/index.html` is hand-written, not generated.
