from common import *
import os
# Output goes to the project root (or to $PAGES_OUT, used by the tests to check the pages are in step).
ROOT = os.environ.get('PAGES_OUT') or os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..') + os.sep
def write(path, html):
    os.makedirs(os.path.dirname(ROOT + path), exist_ok=True)
    open(ROOT + path, 'w').write(html)

# ---------------------------------------------------------------- landing
rows = [
 ('Wire', 'Pipe', 'Carries water (charge) from one part to the next.'),
 ('Battery', 'Pump', 'Pushes water round the loop. A bigger voltage is a harder push.'),
 ('Voltage', 'Pressure', 'How hard the water is pushed. Measured between two places.'),
 ('Current', 'Flow', 'How much water passes each second. Measured in amps.'),
 ('Resistor', 'Narrow neck', 'Restricts the flow. Narrower means less water gets through.'),
 ('Switch', 'Tap', 'Open it and water flows; close it and the loop is broken.'),
 ('Capacitor', 'Rubber-wall tank', 'Stores water by stretching a rubber wall, and gives it back later.'),
 ('Inductor', 'Heavy flywheel', 'Takes time to spin up, and keeps the water moving when you stop pushing.'),
 ('Diode', 'Check valve', 'Lets water through one way only.'),
 ('Transistor', 'Pilot valve', 'A small trickle (or pressure) controls a big flow.'),
 ('Transformer', 'Gearbox', 'Swaps pressure for flow, but only for a back-and-forth (AC) push.'),
]
table = ''.join(f'<tr><td>{a}</td><td>{b}</td><td>{c}</td></tr>' for a, b, c in rows)
land = head('Hydro-Electric: learn electronics by building circuits out of water', 'A puzzle game that teaches electronics through a water analogy: wires are pipes, batteries are pumps, capacitors are rubber-wall tanks. %LEVEL_COUNT% levels, real circuit simulation, for ages 10 and up.', '') + header('', '') + f'''
<main id="main">
  <section class="hero">
    <div>
      <h1 class="biglogo"><svg class="mark xl" viewBox="-14 -4 68 62" aria-hidden="true" focusable="false"><path d="M20 3C20 3 4 22 4 34a16 16 0 0 0 32 0C36 22 20 3 20 3z" fill="#7ee8fa" stroke="#1b2a4e" stroke-width="3" stroke-linejoin="round"/><path transform="translate(20 32) rotate(30) scale(2.1) translate(-20.5 -32.5)" d="M22 19 13 34h6l-2 12 11-16h-6z" fill="#ffd32a" stroke="#1b2a4e" stroke-width="1.2" stroke-linejoin="round"/></svg><span class="drop">Hydro</span>-Electric</h1>
      <p class="pitch">Electricity is invisible, but water isn’t. Build circuits from <b>plumbing supplies</b>, watch the water flow, and learn how real electronics work.</p>
      <div class="cta"><a class="btn go big" href="play/">▶ Play now</a><a class="btn alt" href="science/">How does it work?</a></div>
      <p style="margin-top:14px"><span class="chip">%LEVEL_COUNT% puzzle levels</span><span class="chip">Real circuit simulation</span><span class="chip">Works on phones</span><span class="chip">Build &amp; share your own</span></p>
    </div>
    <figure class="stage" style="margin:0">
      <canvas id="hero-canvas" width="640" height="260" role="img" aria-label="A pump pushing water round a pipe loop through a tap to a water-wheel lamp. The tap opens and closes and the lamp glows when water flows."></canvas>
      <figcaption>Live: a pump, a tap and a lamp. This is level 2, running on the same simulator as the game.</figcaption>
    </figure>
  </section>

  <section class="band" aria-labelledby="how">
    <div class="sectitle"><h2 id="how" class="sticker">How it works</h2></div>
    <ol class="steps">
      <li><h3>Drag in parts</h3><p>Pick pumps, resistors, tanks and valves from the tray, or just tap them on a phone.</p></li>
      <li><h3>Join them with pipes</h3><p>Drag from one round connector to another. Pipe colour shows pressure and droplets show how fast the water flows.</p></li>
      <li><h3>Run the test</h3><p>The game plays a scenario (taps opening and closing, dials turning) and checks the goals against a real simulation.</p></li>
      <li><h3>Learn why</h3><p>Every level ends by linking the water picture to the real electronics, with the actual formulas.</p></li>
    </ol>
  </section>

  <section class="band" aria-labelledby="map">
    <div class="sectitle"><h2 id="map" class="sticker">Every part has a real twin</h2></div>
    <table class="map"><thead><tr><th>In electronics</th><th>In the water world</th><th>What it does</th></tr></thead><tbody>{table}</tbody></table>
    <p style="margin-top:14px"><a class="btn alt" href="guide/">See all 18 parts in the guide</a></p>
  </section>

  <section class="band" aria-labelledby="why">
    <div class="sectitle"><h2 id="why" class="sticker">Why it’s different</h2></div>
    <div class="grid">
      <div class="card"><span class="em">🧪</span><h3>Real, not pretend</h3><p>A genuine circuit simulator runs underneath. Ohm’s law, capacitor charging, inductor spikes and transistor gain all come out of the maths, not scripted animations.</p></div>
      <div class="card"><span class="em">📏</span><h3>Parts have sizes</h3><p>Resistors, capacitors, inductors, pumps and transformers come in different values and behave accordingly. A bigger tank lasts longer. A heavier flywheel is slower to spin up.</p></div>
      <div class="card"><span class="em">💥</span><h3>Things can break</h3><p>Overload a lamp, an LED or a transistor and it burns out. Fitting parts backwards, or leaving the loop open, gets a plain-language explanation.</p></div>
      <div class="card"><span class="em">🧩</span><h3>Every puzzle is solvable</h3><p>Each of the %LEVEL_COUNT% levels has a checked reference solution, and plausible wrong answers are checked to fail.</p></div>
      <div class="card"><span class="em">🛠️</span><h3>Make your own</h3><p>The level editor turns any circuit you build into a challenge, with goals recorded automatically, and a share code to send to a friend.</p></div>
      <div class="card"><span class="em">📱</span><h3>Plays anywhere</h3><p>Phones, tablets and computers. It can be added to your home screen, works offline after the first load, and saves your progress on your device.</p></div>
    </div>
  </section>

  <section class="band" aria-labelledby="who">
    <div class="sectitle"><h2 id="who" class="sticker">Who is it for?</h2></div>
    <div class="grid">
      <div class="card"><h3>🧒 Curious kids (10+)</h3><p>Bright, cartoony and forgiving. Nothing to read before you can start playing: build a loop and the lamp lights.</p></div>
      <div class="card"><h3>🧑‍🏫 Teachers &amp; parents</h3><p>A gentle route into voltage, current and resistance, with lesson ideas and a level-by-level outline. <a href="about/">Read the teacher notes.</a></p></div>
      <div class="card"><h3>🔧 Adults who never quite got it</h3><p>The later levels build real power supplies, transistor switches and timers. <a href="science/">The science page</a> explains it all properly, including where the water picture stops working.</p></div>
    </div>
  </section>

  <section class="band" style="text-align:center">
    <div class="card" style="display:inline-block;max-width:640px"><h2>Ready to get your feet wet?</h2><p>Level 1 takes about a minute: connect a pump to a lamp.</p><a class="btn go big" href="play/">▶ Play now</a></div>
  </section>
</main>
''' + footer('')
write('index.html', land)

# ---------------------------------------------------------------- guide
guide = head('Parts guide · Hydro-Electric', 'Every part in Hydro-Electric: what it is in the water world, what it is in real electronics, the rule that governs it, and where you will find it.', '../') + header('../', 'guide') + '''
<main id="main">
  <div class="pagehead"><div class="sticker"><h1>Parts guide</h1></div>
    <p class="lead">Each part in the game is a water-world cousin of a real electronic component. Here is how every one works, the rule behind it, and where you will find it in real life.</p></div>
  <div id="guide-root"><noscript><p class="card">The parts guide needs JavaScript to build its cards. The <a href="../science/">science page</a> works without it.</p></noscript></div>

  <section class="band" aria-labelledby="ideas">
    <div class="sectitle"><h2 id="ideas" class="sticker">The big ideas</h2></div>
    <div id="lessons-root" class="lessons"></div>
    <p style="margin-top:14px">Want the full story? Read <a href="../science/">the science, explained</a>.</p>
  </section>
</main>
''' + footer('../')
write('guide/index.html', guide)

# ---------------------------------------------------------------- about
about = head('About · For teachers and parents · Hydro-Electric', 'Notes for teachers and parents: what Hydro-Electric teaches, lesson ideas, the level outline, accessibility, privacy and answers to common questions.', '../') + header('../', 'about') + '''
<main id="main">
  <div class="pagehead"><div class="sticker"><h1>About Hydro-Electric</h1></div>
    <p class="lead">A game that makes the invisible visible. It is designed for ages 10 and up, and for adults who want electronics to finally make sense.</p></div>
  <div class="article">
    <nav class="toc card" aria-label="On this page"><h4>On this page</h4><ol>
      <li><a href="#idea">The idea</a></li><li><a href="#teaching">Teaching with it</a></li><li><a href="#levels">The %LEVEL_COUNT% levels</a></li><li><a href="#editor">Level editor</a></li><li><a href="#access">Accessibility</a></li><li><a href="#faq">Questions &amp; privacy</a></li><li><a href="#how">How it is built</a></li></ol></nav>
    <div class="prose">
      <section id="idea"><h2>The idea</h2>
        <p>Electric current cannot be seen, which is why circuits feel like magic. Water can be seen, and most people already have a feel for it: pipes carry it, pumps push it, taps stop it, narrow necks slow it down. Hydro-Electric lays that picture over a <b>real circuit simulator</b> so that what you see (pressure, flow, bursting wheels) corresponds to what actually happens in the circuit (voltage, current, burnt-out bulbs).</p>
        <p>The analogy is a means, not the end. Every part’s card names its real counterpart, gives the real rule (V = I × R, Q = C × V, and so on) and says where you would find it. The <a href="../science/#limits">science page</a> is upfront about where the water picture misleads.</p></section>

      <section id="teaching"><h2>Teaching with it</h2>
        <h3>What it covers</h3>
        <ul><li>Circuits as complete loops; switches; series and parallel.</li><li>Voltage, current and resistance; Ohm’s law; power and why parts burn out.</li><li>Voltage dividers; variable resistors.</li><li>Capacitors and inductors, and their time constants.</li><li>Diodes, LEDs, rectification and Zener regulation.</li><li>Transistors (BJT and MOSFET) as switches and amplifiers.</li><li>AC, transformers and building a simple DC power supply.</li></ul>
        <p>These are topics usually met between ages 10 and 16. The game does not follow any one national curriculum; the level outline below shows what each puzzle teaches so you can match it to yours.</p>
        <h3>Lesson ideas</h3>
        <ul>
          <li><b>Predict, then test.</b> Before pressing Run test, ask pupils to say what the lamp will do and why. Then compare with the simulation.</li>
          <li><b>Break it on purpose.</b> In the Sandbox, overload a lamp or LED and talk about power and current limits.</li>
          <li><b>Read the numbers.</b> Hover or tap any pipe or part to read its pressure (volts) and flow (amps). Check Ohm’s law with a calculator.</li>
          <li><b>Compare with the diagram.</b> The live circuit diagram beside the board draws the same circuit with standard symbols, which is a gentle bridge to schematics on paper.</li>
          <li><b>Swap challenges.</b> Pupils build a circuit in the level editor, mark the goals, and swap share codes.</li>
          <li><b>Follow up with the real thing.</b> After level 8 (the LED), build the same circuit with a battery pack, a resistor and an LED.</li></ul>
        <div class="callout warn"><b>Safety.</b> Real experiments should use batteries or low-voltage kits only. Never experiment with mains electricity.</div>
      </section>

      <section id="levels"><h2>The %LEVEL_COUNT% levels</h2><p>Each level introduces at most one or two new ideas. Hovering a part in the game shows what it is, and finishing a level shows what it taught.</p>
        <div id="levels-root"></div>
        <p style="margin-top:12px"><a class="btn go" href="../play/">▶ Start at level 1</a></p></section>

      <section id="editor"><h2>Level editor</h2>
        <p>Build a circuit that works, mark some parts as goals (🎯) and others as parts to give the player (🎁), and the game records what the circuit does as the goals. Because your own circuit is the reference answer, every challenge you make is solvable. You can then copy a <b>share code</b> and send it to someone, who pastes it into “My challenges”.</p></section>

      <section id="access"><h2>Accessibility</h2>
        <ul><li>Everything is operable by mouse, touch, pen or keyboard. On the board, <kbd>[</kbd> and <kbd>]</kbd> choose the previous or next part or pipe, the arrow keys move the chosen part, <kbd>R</kbd> turns it, <kbd>Delete</kbd> removes it and <kbd>Space</kbd> flips a tap.</li>
          <li>Under the board, “Keyboard &amp; screen-reader controls” lists every part and pipe in words (with its position, state, pressure and flow) and has buttons and menus to add, move, turn, remove and connect parts, so the whole game can be played without seeing or pointing at the canvas. Changes are announced through a polite live region.</li>
          <li>Colours are never the only signal: pressure also has numeric readouts on hover or touch, and polarity is marked with labels (in/out, +/−, B/C/E).</li>
          <li>Parts show their state in words (“SHUT · OFF”, “BURNT OUT!”), not only in animation.</li>
          <li>The animation respects “reduce motion” on this website’s home page.</li>
          <li><b>Known limitation:</b> the water animation itself is only drawn, not described. The controls above give the same information as text, but we have not yet had it tested by regular screen-reader users, so tell us if something is missing.</li></ul></section>

      <section id="faq"><h2>Questions &amp; privacy</h2>
        <details open><summary>Does it need an internet connection?</summary><p>Only to load it the first time. After that it works offline, and can be added to a phone’s home screen.</p></details>
        <details><summary>Where is my progress saved?</summary><p>By default in your own browser, on your own device (local storage): stars, which levels you have seen, the board you were building in each level, your custom challenges and your speed setting. Clearing your browser’s site data erases it, and it does not move between devices. If this site’s server offers it, you can also <b>sign in with Google</b> from the game’s header: your progress is then saved to your account and follows you between devices. Signing in is always optional and the game plays identically without it.</p></details>
        <details><summary>What data do you collect?</summary><p><b>If you do not sign in: none.</b> There are no adverts or analytics, no third-party fonts, and the pages make no requests to other sites.</p><p><b>If you choose to sign in with Google:</b> Google’s sign-in script is loaded only when you open the sign-in window. We then store your name, email address, profile picture link and your game progress (the same items as above) on our server, and a cookie that keeps you signed in. While you are signed in we also keep an <b>activity log</b>: which levels you start and complete, how many stars you earned, and when; entries are deleted automatically after <b>3 months</b>. If you <b>publish a level</b> or <b>rate or review</b> one, that content is shown to other signed-in players with your first name and last initial (never your email). Everything is used only to run the game, save your progress and rank community levels, and is never shared or sold. The sign-in window has a <b>Delete my account and data</b> button that erases all of it at once, and signing out removes the saved copy from the device. Children under the age at which they may consent to an online account in their country should ask a parent or teacher before signing in.</p></details>
        <details><summary>What devices does it work on?</summary><p>Any recent browser on a phone, tablet or computer. On a phone the board zooms to fit what you are building; use the Zoom button to see the whole board.</p></details>
        <details><summary>I can’t get a lamp to light. Help!</summary><p>Water needs a complete loop. Look for the pulsing orange rings after a test: they mark connectors with no pipe. Parts such as diodes and LEDs only work one way round, and are labelled “in” and “out”. The 🪄 “Place a component for me” button adds the next part you need.</p></details>
        <details><summary>Are the circuits really accurate?</summary><p>Yes, within stated simplifications. See <a href="../science/#sim">how the simulation works</a>. Part values for capacitors and inductors are scaled so effects take seconds instead of microseconds.</p></details>
        <details><summary>How do I start over?</summary><p>Use “Clear board” to remove your parts from a level. To erase all progress, clear this site’s data in your browser settings.</p></details>
      </section>

      <section id="how"><h2>How it is built</h2>
        <p>Hydro-Electric is written in TypeScript with no game framework. A purpose-built circuit simulator (modified nodal analysis, with Newton iteration for the non-linear parts) runs 500 steps per simulated second, and a canvas renderer draws the water world on top. The code is covered by an automated test suite that checks, among other things, that all %LEVEL_COUNT% levels have working solutions and that wrong answers fail.</p></section>
    </div>
  </div>
</main>
''' + footer('../')
write('about/index.html', about)
print('ok')
