# squint

Finds the layout mistakes your site has on screens you did not check: a button pushed below the fold, a timer lying on the heading, text cut off by its own card.

squint opens your site in a real browser, walks through it like a visitor, repeats the same walk at six screen sizes, and has Claude look at every photo. Each report then gets a second look in a fresh session, by a reviewer told to prove it wrong. What survives goes into one HTML page with the place outlined in red.

```
$ node src/cli.ts run tea=http://127.0.0.1:8931/ --steps 8
[tea 35s] walked 4 screens: Tea picker / Brewing timer / Enjoy result / About
[tea 61s] photographed 24 screens at 6 sizes
[tea 81s] 10 candidates
[tea 121s] done: 3 issues, 0 rejected, 0 unchecked, looked at 24/24 screens, 0 gaps, 43 calls, list price $1.21
  - [blocks] "It is ready" button is pushed below the screen (tiny, short, land)
  - [ugly] Timer pill covers the end of the brewing timer heading (ref, tiny, short)
  - [ugly] Brewing text spills out of the tea picker cards on tiny screens (tiny)
```

That is a real run on a small demo page with three mistakes planted in it.

## Setup

You need Node 24 or later and [Claude Code](https://code.claude.com), installed and signed in. squint calls the `claude` command, so runs count against your Claude plan or API account. It has only been run on macOS.

```bash
git clone https://github.com/tyler-y-liu/squint.git
cd squint
npm install
npx playwright-core install chromium
```

## Use

```bash
node src/cli.ts run mysite=https://example.com
node src/cli.ts report runs/latest
```

The first command saves photos and results in `runs/latest`. The second builds `runs/latest/report.html` from them.

| Option | Default | |
|---|---|---|
| `--steps` | `30` | How many actions to take while walking the site |
| `--out` | `runs/latest` | Where results go |
| `--walk` | | Repeat a saved walk (`<out>/<name>/walk.json`) instead of exploring. Use it to check a fix. |
| `--lang` | `en` | Language of the report: `en` or `zh` |
| `--locale` | `en-US` | Browser language the site sees. Defaults to `zh-HK` with `--lang zh`, and to the saved walk's own language with `--walk`. |

Set `SQUINT_CLAUDE` if `claude` is somewhere unusual. The exit code is 0 when every photo was looked at and every report got its second look, 1 when something was missed, and 2 for wrong usage. Finding problems does not change it.

## What it does to your site

It is built not to change anything. Every request other than GET and HEAD is refused, the page's WebSockets are closed, service workers and shared workers are off, and it does not leave the host you gave it. Two things still get through: a site that changes data on a plain GET, and a WebSocket opened inside a web worker. If your site does either, use a test copy.

The photos are sent to Claude, so do not point it at pages you may not share.

## How accurate is it?

I tested it on 16 layout mistakes that had been fixed in my own websites. For each one squint followed the same fixed walk through the version before the fix and the version after it.

- **Found:** 15 of 16. One of those is luck: repeated three times, it was reported once. Expect about 14.
- **Missed:** a picture half covered by a patterned card back. It was missed three times out of three, probably because it looks deliberate.
- **Fixed mistakes reported again:** none.
- **Other reports on the fixed versions:** 17. In 15 the problem was visible in the photo, though a few were very slight. 2 were wrong.

Read these numbers with care:

- squint was developed against these same websites, so expect less on yours.
- The walks were fixed in advance. This measures whether it sees a mistake, not whether it finds its way to the screen.
- The expected answers were written down before the runs, but an AI assistant did the grading from the photos, not a person.
- The reports were written in Chinese. The English mode has the same instructions and has only been tried on the demo above.

## Limits

- Only the first six screenfuls of a long page are looked at.
- It cannot sign in, and anything that needs saving to a server will fail.
- It emulates phones and tablets in Chromium. Bugs that only Safari has will not show.
- The walk is chosen by a model, so two runs can visit different screens. The report lists what was not covered.

## License

MIT
