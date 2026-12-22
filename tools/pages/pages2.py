from common import *
from pages1 import write
import math

def curve(f, x0, x1, y0, y1, n=60):
    return ' '.join(f'{x0 + (x1-x0)*k/n:.1f},{f(k/n):.1f}' for k in range(n+1))

# RC curve: x 40..300 (0..5 tau), y 130 (0 V) .. 20 (full)
rc = curve(lambda t: 130 - 110*(1 - math.exp(-5*t)), 40, 300, 0, 0)
x_tau = 40 + 260/5
y_63 = 130 - 110*0.632
svg_rc = f'''<svg viewBox="0 0 330 165" role="img" aria-labelledby="rct rcd"><title id="rct">Capacitor charging curve</title><desc id="rcd">The voltage rises quickly at first and levels off. After one time constant it has reached 63 percent of its final value.</desc>
<g fill="none" stroke="#1b2a4e" stroke-width="2"><path d="M40 20V130H305"/><polyline stroke="#0ea5e9" stroke-width="3.5" points="{rc}"/><path stroke-dasharray="4 4" stroke-width="1.5" d="M40 20H300M40 {y_63:.1f}H{x_tau:.1f}V130"/></g>
<g font-family="Fredoka, sans-serif" font-size="11" fill="#1b2a4e"><text x="4" y="24">full</text><text x="4" y="{y_63+4:.1f}">63%</text><text x="{x_tau-6:.1f}" y="145">τ = R×C</text><text x="270" y="145">5τ</text><text x="150" y="160">time →</text></g></svg>'''

# AC / rectified / smoothed
def sine(t): return 30 - 22*math.sin(2*math.pi*t)
def half(t): return 52 - 22*max(0, math.sin(2*math.pi*t))
def full(t): return 52 - 22*abs(math.sin(2*math.pi*t))
# smoothed full-wave: peaks every half cycle, droop between
def smooth(t):
    ph = (t*2) % 1
    return 52 - 22*(1 - 0.3*ph)
def row(f, y_off, col):
    return f'<polyline fill="none" stroke="{col}" stroke-width="3" transform="translate(0,{y_off})" points="{curve(f, 10, 150, 0, 0, 80)}"/>'
svg_ac = f'''<svg viewBox="0 0 320 250" role="img" aria-labelledby="act acd"><title id="act">AC, rectified and smoothed waveforms</title><desc id="acd">Four small graphs. Alternating current swings up and down. Half-wave rectified keeps only the upward humps. Full-wave rectified flips the downward humps up. Smoothed is nearly flat with small ripples.</desc>
<g font-family="Fredoka, sans-serif" font-size="11" fill="#1b2a4e">
<text x="170" y="40">AC from the wall: swings both ways</text>
<text x="170" y="100">Half-wave (one diode): humps only</text>
<text x="170" y="160">Full-wave (bridge): every hump up</text>
<text x="170" y="220">+ smoothing tank: nearly steady</text></g>
<g fill="none" stroke="#1b2a4e" stroke-width="1" opacity=".35"><path d="M10 30H150M10 90H150M10 150H150M10 210H150"/></g>
<polyline fill="none" stroke="#a78bfa" stroke-width="3" points="{curve(lambda t: 30-20*math.sin(4*math.pi*t), 10, 150, 0, 0, 100)}"/>
<polyline fill="none" stroke="#ff5e7e" stroke-width="3" points="{curve(lambda t: 100-20*max(0, math.sin(4*math.pi*t)), 10, 150, 0, 0, 100)}"/>
<polyline fill="none" stroke="#ff5e7e" stroke-width="3" points="{curve(lambda t: 160-20*abs(math.sin(4*math.pi*t)), 10, 150, 0, 0, 100)}"/>
<polyline fill="none" stroke="#0ea5e9" stroke-width="3" points="{curve(lambda t: 220-20*(1-0.22*((t*4)%1)), 10, 150, 0, 0, 100)}"/></svg>'''

svg_loop = '''<svg viewBox="0 0 640 230" role="img" aria-labelledby="lpt lpd"><title id="lpt">A water loop beside the matching electric circuit</title><desc id="lpd">On the left a pump pushes water round a pipe through a narrow neck and a water wheel. On the right a battery pushes current round a wire through a resistor and a lamp.</desc>
<g font-family="Fredoka, sans-serif" font-size="13" fill="#1b2a4e" text-anchor="middle" stroke="none">
<text x="150" y="22" font-weight="700" font-size="16">Water</text><text x="490" y="22" font-weight="700" font-size="16">Electricity</text></g>
<g fill="none" stroke="#1b2a4e" stroke-width="5" stroke-linejoin="round">
<path d="M50 60H250V190H50Z" stroke="#38bdf8" stroke-width="9"/><path d="M50 60H250V190H50Z" stroke="#1b2a4e" stroke-width="2"/>
<path d="M390 60H590V190H390Z" stroke-width="3"/></g>
<g stroke="#1b2a4e" stroke-width="3" fill="#fff">
<circle cx="50" cy="125" r="24" fill="#ff6b6b"/><path d="M130 52 150 60 130 68ZM130 182 150 190 130 198Z" fill="#1b2a4e"/>
<path d="M150 52L180 60L150 68" fill="none"/><circle cx="250" cy="125" r="22" fill="#ffd32a"/>
<path d="M385 108V142M395 116V134" stroke-width="5"/><rect x="480" y="46" width="60" height="28" rx="4"/><circle cx="590" cy="125" r="22" fill="#ffd32a"/><path d="M575 110L605 140M605 110L575 140" fill="none"/></g>
<g font-family="Fredoka, sans-serif" font-size="13" fill="#1b2a4e" text-anchor="middle">
<text x="50" y="165">pump</text><text x="150" y="42">narrow neck</text><text x="250" y="160">water wheel</text><text x="150" y="214">pressure pushes water round the loop</text>
<text x="390" y="165">battery</text><text x="510" y="42">resistor</text><text x="590" y="160">lamp</text><text x="490" y="214">voltage pushes current round the circuit</text></g></svg>'''

def fig(svg, cap): return f'<figure class="diagram">{svg}<figcaption>{cap}</figcaption></figure>'
def two(a, b): return f'<div class="twocol"><div>{a}</div><div>{b}</div></div>'

toc = [('what','What is electricity?'),('vir','Voltage, current, resistance'),('loops','Loops, series and parallel'),('power','Power and burning out'),('resistors','Resistors and dividers'),('caps','Capacitors'),('inductors','Inductors'),('diodes','Diodes, LEDs and Zeners'),('transistors','Transistors'),('ac','AC and transformers'),('supply','A power supply'),('limits','Where the water analogy breaks down'),('sim','How the game simulates it'),('gloss','Glossary')]
toc_html = ''.join(f'<li><a href="#{i}">{t}</a></li>' for i, t in toc)

body = f'''
      <section id="what"><h2>What is electricity?</h2>
        <p>Everything is made of atoms, and in a metal such as copper some electrons are free to wander between atoms. Electric <b>current</b> is those charges being pushed in the same direction, all along a wire at once, like water already filling a hosepipe: turn the tap and water comes out of the far end immediately, even though each drop moves only slowly.</p>
        <p>That is true of electricity too. The charges themselves drift along a wire at roughly a millimetre per second, but the push travels as a wave at a large fraction of the speed of light, which is why a lamp lights the instant you flick the switch.</p>
        <div class="callout"><b>Which way does it flow?</b> By an old convention (set before electrons were discovered) current is drawn flowing from the <b>+</b> side of a battery round to the <b>−</b> side. The actual electrons move the other way. It makes no difference to any calculation, and the game follows the convention: droplets leave the pump’s + side.</div>
        {fig(svg_loop, 'The water loop and the electric circuit have the same shape. This is the whole idea of the game.')}</section>

      <section id="vir"><h2>Voltage, current and resistance</h2>
        <div class="twocol"><div><h3>Voltage (V)</h3><p><b>Pressure.</b> Measured in volts, always between two points: the difference in “push” between them. Pipe colour in the game shows it.</p></div>
        <div><h3>Current (I)</h3><p><b>Flow.</b> Measured in amps (A): how much charge passes a point each second. Droplet speed shows it. A milliamp (mA) is a thousandth of an amp.</p></div>
        <div><h3>Resistance (R)</h3><p><b>Narrowness.</b> Measured in ohms (Ω): how strongly a part restricts the current.</p></div></div>
        <p>The three are tied together by <b>Ohm’s law</b>:</p>
        <span class="formula">V = I × R &nbsp;&nbsp;⇔&nbsp;&nbsp; I = V ÷ R</span>
        <p><b>Worked example.</b> The game’s lamp has about 60 Ω and is built for 6 V. Connected to a 6 V supply, the current is 6 ÷ 60 = 0.1 A (100 mA). Double the pressure to 12 V and the current doubles to 0.2 A, which is far more than the lamp can take. That is level 3, and the reason resistors exist.</p>
        <p>Pressure is only ever a <i>difference</i>. We choose a reference point, called <b>ground</b> or 0 V, like sea level when measuring height. In the game, the − side of the first pump is 0 V.</p></section>

      <section id="loops"><h2>Loops, series and parallel</h2>
        <p>Current needs a complete loop. Break it anywhere (a switch, a loose wire) and the flow stops everywhere in the loop. Levels 1 and 2.</p>
        {two('<h3>In series</h3><p>Parts in one chain. <b>The same current</b> goes through each; the voltages <b>add up</b>.</p><span class="formula">R<sub>total</sub> = R₁ + R₂ + R₃</span><p>Like two narrow necks one after the other: the water must squeeze through both.</p>', '<h3>In parallel</h3><p>Parts side by side. Each gets <b>the same voltage</b>; the currents <b>add up</b>.</p><span class="formula">1/R<sub>total</sub> = 1/R₁ + 1/R₂</span><p>Like adding a second pipe: more water gets through, so the total resistance falls.</p>')}
        <p>The lights in a house are wired in parallel, so each gets the full supply voltage and each has its own switch (level 5).</p></section>

      <section id="power"><h2>Power and burning out</h2>
        <p><b>Power</b> is how fast energy is being transferred, in watts (W):</p>
        <span class="formula">P = V × I &nbsp;=&nbsp; I² × R &nbsp;=&nbsp; V² ÷ R</span>
        <p>The game’s lamp is rated 0.6 W (6 V × 0.1 A). Push it to about 1 W and the filament melts. LEDs fail on current: red LEDs like about 20 mA and break well above that. Transistors and Zener diodes overheat when volts × amps across them is too large. This is why real circuits are designed around the limits of each part.</p>
        <p>Where does the energy go? Mostly into heat, plus light in a lamp or LED and motion in a motor. <b>Charge is not used up</b>: the same current that leaves the battery comes back to it. It is <i>energy</i> that is handed over along the way.</p></section>

      <section id="resistors"><h2>Resistors and voltage dividers</h2>
        <p>A resistor does one job: it <b>restricts the current</b>. Put one in series with a delicate part and, whatever the supply pushes, the current can’t exceed supply ÷ total resistance. That is how a 9 V pump can safely run a 6 V lamp (level 3), and how an LED is protected (level 8).</p>
        <p>Because the same current flows through every part in a chain, the supply voltage gets <i>shared</i> between them in proportion to their resistances. This is a <b>voltage divider</b>, and it is how volume knobs and light sensors turn a resistance into a voltage (levels 6 and 16):</p>
        <span class="formula">V<sub>out</sub> = V<sub>in</sub> × R₂ ÷ (R₁ + R₂)</span>
        <p>With 200 Ω above and 100 Ω below on a 12 V supply, the lower one gets 12 × 100 ÷ 300 = 4 V.</p></section>

      <section id="caps"><h2>Capacitors: the rubber-wall tank</h2>
        <p>A capacitor stores charge on two plates separated by an insulator. In the water world, it is a tank cut in half by a stretchy rubber wall: no water crosses the wall, but water pushed into one side shoves the same amount out of the other. When the wall is fully stretched, the flow stops.</p>
        <span class="formula">Q = C × V</span>
        <p>Charge it through a resistor and it fills along a curve: fast at first, then slower and slower. After one <b>time constant</b>, τ = R × C, it has reached 63% of the supply voltage, and after about 5τ it is practically full.</p>
        {fig(svg_rc, 'Charging a capacitor through a resistor. Draining follows the mirror-image curve.')}
        <p>Capacitors block steady DC but let changing signals through, and they supply a load when the source goes away: camera flashes, timers (level 19: 100 kΩ × 100 µF = 10 s) and smoothing in power supplies (levels 9 and 12).</p></section>

      <section id="inductors"><h2>Inductors: the heavy flywheel</h2>
        <p>An inductor is a coil of wire. Current through it makes a magnetic field that stores energy, and the coil <b>resists changes</b> in current, like a flywheel resists changes in speed:</p>
        <span class="formula">V = L × (change in current ÷ change in time)</span>
        <p>Current builds up with time constant τ = L ÷ R. The same effect has a dramatic side: interrupt the current suddenly and the coil produces a huge voltage spike while trying to keep it going. That is what makes the spark in a car’s ignition coil, and it is why the tap sparks in level 13. The cure is a <b>flyback diode</b> that gives the current a safe loop to die away in.</p>
        <p>A motor’s windings are an inductor, which is why the game’s motor has a heavy rotor and a spike when you switch it off.</p></section>

      <section id="diodes"><h2>Diodes, LEDs and Zeners</h2>
        <p>A <b>diode</b> is a one-way valve: current flows from anode to cathode (the way the triangle points) and is blocked the other way. A silicon diode “costs” about 0.7 V to open. An <b>LED</b> is a diode that glows (about 1.9 V for red) and needs a resistor: R = (V<sub>supply</sub> − V<sub>LED</sub>) ÷ I. For 6 V and 20 mA that is (6 − 1.9) ÷ 0.02 ≈ 205 Ω, so a 220 Ω resistor is the classic choice.</p>
        <p>One diode after an AC source gives a <b>half-wave rectifier</b>. Four arranged in a diamond give a <b>full-wave bridge</b>. A <b>Zener diode</b> is built to conduct backwards at a set voltage (its breakdown rating), and then holds that voltage steady, which makes a simple regulator (level 20).</p></section>

      <section id="transistors"><h2>Transistors: pilot valves</h2>
        <p>A transistor lets a <i>small</i> signal control a <i>large</i> flow. The game has two kinds:</p>
        {two('<h3>BJT (trickle-pilot)</h3><p>A small current into the <b>base</b> allows a much bigger current from <b>collector</b> to <b>emitter</b>: I<sub>C</sub> ≈ gain × I<sub>B</sub> (gain about 100 here). The base-emitter junction is itself a diode, so the base needs ≈0.7 V and a resistor to limit its current (levels 15, 16).</p>', '<h3>MOSFET (pressure-pilot)</h3><p>The voltage on the <b>gate</b> opens the channel between <b>drain</b> and <b>source</b>. The gate draws almost no current, but it behaves like a tiny capacitor that holds its charge, so it needs a pull-down resistor to switch off (levels 18, 19).</p>')}
        <p>As a switch, transistors are the building blocks of every computer chip. As amplifiers, they make a small signal bigger.</p></section>

      <section id="ac"><h2>AC and transformers</h2>
        <p><b>Alternating current</b> (AC) pushes forwards then backwards, again and again: 50 or 60 times a second from a wall socket. It’s the piston pump in the game. It is used for power distribution because a <b>transformer</b> can change its voltage easily.</p>
        <p>A transformer is two coils sharing an iron core. A changing current in the primary makes a changing magnetic field, which drives a current in the secondary:</p>
        <span class="formula">V<sub>secondary</sub> = V<sub>primary</sub> × N<sub>secondary</sub> ÷ N<sub>primary</sub></span>
        <p>Power in is about equal to power out, so what you gain in voltage you lose in current, and vice versa. It does nothing with steady DC, and the two sides are electrically separate.</p>
        <p><b>Why power lines use high voltage.</b> Power lost in a cable is I² × R. Sending the same power at ten times the voltage needs a tenth of the current, so the loss falls a hundredfold. Transformers step the voltage up at the power station and back down near your home.</p></section>

      <section id="supply"><h2>Putting it together: a power supply</h2>
        <p>The final level combines it all: a transformer steps the AC voltage down, a diode bridge flips the backward humps so the current always runs one way, and a capacitor fills in the gaps between humps. This is what is inside most plug-in adaptors made before switching supplies took over.</p>
        {fig(svg_ac, 'From AC to a steady DC supply: rectify, then smooth.')}</section>

      <section id="limits"><h2>Where the water analogy breaks down</h2>
        <p>Analogies are scaffolding. Use them to get started, then let them go. These are the places where the water picture would mislead you:</p>
        <ul>
          <li><b>Electrons don’t spill.</b> A cut pipe leaks, but a cut wire just stops the flow. (Charge can jump gaps as a spark if the voltage is high enough, which is what happens at the tap in level 13.)</li>
          <li><b>Charge isn’t used up.</b> Water pressure can drop as it flows, and so does voltage, but the <i>amount</i> of charge flowing is the same all the way round a loop. It is energy that is transferred.</li>
          <li><b>Water has weight and electricity doesn’t really.</b> There is no gravity, no sloshing and no “pipe full of air”. The inertia that the flywheel stands for in an inductor comes from magnetism, not mass.</li>
          <li><b>The signal is fast, the charge is slow.</b> A pipe of water starts to flow almost at once, but sound-in-water travels at about 1.5 km/s. The electrical signal travels hundreds of thousands of kilometres per second.</li>
          <li><b>Transformers and transistors have no neat water cousin.</b> The gearbox and the pilot valves are inventions to make the <i>behaviour</i> visible. Real transformers have no moving parts, and a real transistor is a sliver of silicon.</li>
          <li><b>Batteries aren’t pumps.</b> A battery makes its push by chemistry and runs down. A pump has a fixed flow rate for a given pressure. Our pumps have an internal resistance (2 Ω) so that they behave a little like real batteries.</li>
          <li><b>Electricity is dangerous in ways the game isn’t.</b> A 6 V game pump can’t hurt you. Mains electricity can kill. Never experiment with it.</li></ul></section>

      <section id="sim"><h2>How the game simulates it</h2>
        <p>Underneath the cartoon is a real circuit simulator. Each part becomes an equation, the whole circuit becomes a system of equations (<b>modified nodal analysis</b>), and it is solved 500 times per simulated second using <b>backward-Euler</b> time stepping. Non-linear parts (diodes, Zeners, transistors) are solved by <b>Newton iteration</b>, with SPICE-style limiting so that it doesn’t wander off. The models are standard ones:</p>
        <ul><li>Diodes: the Shockley equation. Zeners add a reverse breakdown.</li><li>BJT: the Ebers–Moll model with gain ≈ 100.</li><li>MOSFET: the level-1 square-law model with a 2 V threshold.</li><li>Transformer: two coupled windings with 99% coupling.</li><li>Wires are 0.05 Ω; the pump has 2 Ω of internal resistance.</li></ul>
        <h3>Simplifications to know about</h3>
        <ul><li><b>Capacitor and inductor sizes are scaled.</b> The game uses capacitors from 10 µF to 100 mF and inductors from 5 H to 100 H so that effects take seconds, not microseconds. Real inductors of that size would be enormous, but the equations are the same.</li>
          <li>The lamp is a constant 60 Ω. A real filament’s resistance rises as it heats.</li>
          <li>Parts burn out at set limits (for example about 1 W for the lamp) and stay burnt.</li>
          <li>The game board is a tidy grid with ideal connections. Real circuits have stray resistance, capacitance and noise.</li></ul>
        <p>An automated test suite checks that all %LEVEL_COUNT% levels have a working reference solution and that plausible wrong answers fail.</p></section>

      <section id="gloss"><h2>Glossary</h2>
        <table class="map"><thead><tr><th>Quantity</th><th>Symbol</th><th>Unit</th><th>Water-world version</th></tr></thead><tbody>
          <tr><td>Voltage</td><td>V</td><td>volt (V)</td><td>pressure difference</td></tr>
          <tr><td>Current</td><td>I</td><td>amp (A)</td><td>flow rate</td></tr>
          <tr><td>Resistance</td><td>R</td><td>ohm (Ω)</td><td>narrowness</td></tr>
          <tr><td>Power</td><td>P</td><td>watt (W)</td><td>how fast energy is moved</td></tr>
          <tr><td>Capacitance</td><td>C</td><td>farad (F)</td><td>tank size</td></tr>
          <tr><td>Inductance</td><td>L</td><td>henry (H)</td><td>flywheel weight</td></tr>
          <tr><td>Frequency</td><td>f</td><td>hertz (Hz)</td><td>pushes and pulls per second</td></tr>
          <tr><td>Charge</td><td>Q</td><td>coulomb (C)</td><td>amount of water</td></tr></tbody></table></section>
'''
science = head('The science of Hydro-Electric: electronics explained with water', 'Voltage, current, resistance, capacitors, inductors, diodes, transistors and transformers explained with the water analogy, including where the analogy breaks down.', '../') + header('../', 'science') + f'''
<main id="main">
  <div class="pagehead"><div class="sticker"><h1>The science, explained</h1></div>
    <p class="lead">The ideas behind the game: how electric circuits work, how each part behaves, and an honest look at where the water analogy stops being true.</p></div>
  <div class="article">
    <nav class="toc card" aria-label="On this page"><h4>On this page</h4><ol>{toc_html}</ol></nav>
    <div class="prose">{body}
      <p style="text-align:center"><a class="btn go big" href="../play/">▶ Try it in the game</a></p></div>
  </div>
</main>
''' + footer('../')
write('science/index.html', science)
print('ok')

# ---------------------------------------------------------------- admin (not linked from the public pages)
admin = head('Admin · Hydro-Electric', 'Administration for Hydro-Electric.', '../').replace('<meta name="description"', '<meta name="robots" content="noindex, nofollow" />\n  <meta name="description"') + header('../', '') + '''<main id="main" class="adminpage">
  <div class="pagehead"><div class="sticker"><h1>Admin</h1></div></div>
  <div id="admin-root"><noscript><p class="card">The admin area needs JavaScript.</p></noscript></div>
</main>
''' + footer('../', script=False).replace('</body>', '<script type="module" src="/src/admin.ts"></script>\n</body>')
write('admin/index.html', admin)
