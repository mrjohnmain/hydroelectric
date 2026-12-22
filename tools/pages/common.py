NAV = [('play/', 'Play', 'play'), ('guide/', 'Parts guide', 'guide'), ('science/', 'The science', 'science'), ('about/', 'About', 'about')]

def head(title, desc, pre):
    return f'''<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="theme-color" content="#1b2a4e" />
  <title>{title}</title>
  <meta name="description" content="{desc}" />
  <meta property="og:title" content="{title}" />
  <meta property="og:description" content="{desc}" />
  <meta property="og:type" content="website" />
  <link rel="manifest" href="{pre}manifest.webmanifest" />
  <link rel="icon" href="{pre}icon.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="{pre}icon.svg" />
  <link rel="stylesheet" href="/src/site.css" />
</head>
'''

def header(pre, cur):
    def a(h, t, k):
        cur_attr = ' aria-current="page"' if k == cur else ''
        cls = ' class="play"' if k == 'play' else ''
        return '<a href="' + pre + h + '"' + cur_attr + cls + '>' + t + '</a>'
    links = ''.join(a(h, t, k) for h, t, k in NAV)
    return f'''<body>
<a class="skip" href="#main">Skip to content</a>
<header class="sitebar">
  <a class="brand" href="{pre or './'}"><svg class="mark" viewBox="-14 -4 68 62" aria-hidden="true" focusable="false"><path d="M20 3C20 3 4 22 4 34a16 16 0 0 0 32 0C36 22 20 3 20 3z" fill="#7ee8fa" stroke="#1b2a4e" stroke-width="3" stroke-linejoin="round"/><path transform="translate(20 32) rotate(30) scale(2.1) translate(-20.5 -32.5)" d="M22 19 13 34h6l-2 12 11-16h-6z" fill="#ffd32a" stroke="#1b2a4e" stroke-width="1.2" stroke-linejoin="round"/></svg><span class="word">Hydro-Electric</span></a>
  <nav aria-label="Main">{links}</nav>
</header>
'''

def footer(pre, script=True):
    return f'''<footer class="sitefoot">
  <div class="cols">
    <div><h4 class="flogo"><svg class="mark" viewBox="-14 -4 68 62" aria-hidden="true" focusable="false"><path d="M20 3C20 3 4 22 4 34a16 16 0 0 0 32 0C36 22 20 3 20 3z" fill="#7ee8fa" stroke="#1b2a4e" stroke-width="3" stroke-linejoin="round"/><path transform="translate(20 32) rotate(30) scale(2.1) translate(-20.5 -32.5)" d="M22 19 13 34h6l-2 12 11-16h-6z" fill="#ffd32a" stroke="#1b2a4e" stroke-width="1.2" stroke-linejoin="round"/></svg>Hydro-Electric</h4><p>Learn electronics by building circuits from plumbing supplies. Every circuit is real, and every puzzle can be solved.</p></div>
    <div><h4>Play</h4><a href="{pre}play/">Start the game</a><a href="{pre}play/">Build your own challenge</a><a href="{pre}about/#levels">All %LEVEL_COUNT% levels</a></div>
    <div><h4>Learn</h4><a href="{pre}guide/">Parts guide</a><a href="{pre}science/">The science explained</a><a href="{pre}science/#limits">Where the analogy breaks down</a></div>
    <div><h4>About</h4><a href="{pre}about/">For teachers &amp; parents</a><a href="{pre}about/#faq">Questions &amp; privacy</a></div>
  </div>
  <p class="small">Hydro-Electric uses a real circuit simulator, but its parts are scaled so effects happen in seconds. Never experiment with mains electricity: use batteries and low-voltage kits.</p>
</footer>
''' + ('<script type="module" src="/src/site.ts"></script>\n' if script else '') + '</body>\n</html>\n'
