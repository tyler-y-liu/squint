import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import type { Finding, Walk } from "../src/types.ts";

// Stands in for the second reviewer, who agrees with every report that reaches him.
const dir = mkdtempSync(join(tmpdir(), "squint-broken-")), stub = join(dir, "claude");
writeFileSync(stub, `#!/usr/bin/env node
process.stdin.resume().on("end", () => console.log(JSON.stringify({ structured_output: { verdicts: [{ n: 0, sameScreen: true, real: true, reason: "r", severity: "blocks" }] }, total_cost_usd: 0 })));`);
chmodSync(stub, 0o755);
process.env.SQUINT_CLAUDE = stub;
const { launch } = await import("../src/browser.ts");
const { confirm } = await import("../src/confirm.ts");
const { sortFaults } = await import("../src/faults.ts");
const { replay } = await import("../src/replay.ts");
const { REFERENCE, TARGETS } = await import("../src/sizes.ts");

const clock = `<p id=c>0</p><script>setInterval(()=>c.textContent=+c.textContent+1,300)</script>`;
const spin = `<style>@keyframes s{to{transform:translateX(200px)}}i{display:block;width:40px;height:40px;background:red;animation:s 1s infinite alternate}</style><i></i>`;
const pages: Record<string, string> = {
  // One dead control among many that answer in ways a photo does not show.
  "/quiet": `<style>button:hover,button:active{background:gold}</style><button>dead</button><a href="#">dead link</a>
    <button onclick="new Audio('/a.mp3').play().catch(()=>{})">sound</button>
    <button onclick="new AudioContext().createOscillator().start()">beep</button>
    <button onclick="localStorage.setItem('a','1')">remember</button>
    <button onclick="fetch('/ok')">load</button>
    <button onclick="alert(1)">warn</button>
    <button onclick="f.click()">upload</button><input type=file id=f hidden>
    <button onclick="this.dataset.on=1">mark</button>
    <button onclick="setTimeout(()=>document.body.append('late'),700)">slow</button>
    <button aria-pressed=false aria-current=page>here</button>
    <a href="mailto:a@b.test">mail</a>`,
  "/busy": `${clock}${spin}<button>dead</button><button onclick="document.documentElement.className='dark'">theme</button>`,
  "/once": `<button onclick="if(performance.now()>4500)this.textContent='ok'">sleepy</button>`,
  "/draws": `<canvas id=k width=300 height=300></canvas><script>const x=k.getContext('2d');let n=0;setInterval(()=>x.fillRect(n++%300,5,1,9),50)</script><button onclick="x.fillStyle='red'">colour</button>`,
  "/saves": `<button onclick="fetch('/save',{method:'POST'}).catch(()=>{window.off=1})">save</button><button onclick="if(!window.off)document.body.append('x')">after</button><script>addEventListener('click',()=>{if(window.off)setTimeout(()=>{throw new Error('no answer')})})</script>`,
  "/counted": `<style>@keyframes b{90%,100%{opacity:0}}b{position:fixed;right:9px;bottom:9px;width:9px;height:9px;background:red;animation:b 3s steps(1) infinite}</style><b></b><script>fetch('/api/funnel.track',{method:'POST'}).catch(()=>{});setTimeout(()=>document.body.insertAdjacentHTML('beforeend','<button>late</button>'),4500)</script>`,
  "/faults": `<img src="/gone.png?key=secret"><script>fetch('/api/me');fetch('/api/list');navigator.serviceWorker.register('/sw.js');fetch('/x',{method:'POST',keepalive:true}).catch(()=>{})</script><a href="/nowhere">more</a>`,
  "/throws": `<button onclick="null.boom">go</button><img src="/1.png"><img src="/2.png"><script>navigator.serviceWorker.register('/sw.js').then(r=>r.addEventListener('updatefound',()=>{}))</script>`,
  "/small": `<input id=q value=1><input type=checkbox id=c><div id=h></div><script>h.attachShadow({mode:'open'}).innerHTML='<p>0</p>'</script><button onclick="q.value=2">plus</button><button onclick="c.checked=true">all</button><button onclick="h.shadowRoot.firstChild.textContent=1">part</button><button onclick="document.cookie='a=1'">cookie</button><button>nothing</button>`,
  "/pushed-out": `<style>#b{position:fixed;top:200px}@media(max-width:350px){#b{left:400px}}</style><h1>shop</h1><button id=b onclick="this.remove()">Next</button><a href="#">more</a>`,
  "/hover": `<div onmouseenter="m.hidden=false"><button>menu</button><p id=m hidden>one</p></div>`,
};
let browser: Browser, site: Server, home = "";
before(async () => {
  site = createServer((q, res) => {
    const path = q.url!.split("?")[0]!;
    if (path === "/api/me") return void res.writeHead(401).end();
    if (path === "/api/list") return void res.writeHead(500).end();
    if (path === "/ok") return void res.end("ok");
    if (!pages[path]) return void res.writeHead(404).end("no such page");
    res.setHeader("content-type", "text/html").end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">${pages[path]}`);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  home = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  browser = await launch();
});
after(async () => { await browser.close(); site.close(); });

const walk = (path: string, ...names: string[]): Walk => ({
  site: `s${path.slice(1)}`, url: home + path, sideways: false, notes: [],
  stops: [...names, null].map((n) => ({ screen: "x", capture: false, next: n ? { do: "click", el: { tag: /link|mail|more/.test(n) ? "a" : "button", name: n, nth: 0 } } : null })),
});
const dead = async (w: Walk) => { const r = await replay(browser, w, REFERENCE, dir, true); return { ...r, names: r.silent.map((f) => w.stops[f.stop]!.next as { el: { name: string } }).map((a) => a.el.name) }; };

test("a dead button and a dead link are found, and nothing that answers by sound, memory, request, dialog or a hidden mark", async () => {
  const r = await dead(walk("/quiet", "dead", "dead link", "sound", "beep", "remember", "load", "warn", "upload", "mark", "slow", "here", "mail"));
  assert.equal(r.stoppedAt, null);
  assert.deepEqual(r.names, ["dead", "dead link"]);
});

test("a clock and an animation neither hide a dead button nor pass for an answer", async () => {
  assert.deepEqual((await dead(walk("/busy", "dead", "theme"))).names, ["dead"]);
});

test("a visitor counter, a blinking star and a button that comes late do not hide a dead button", async () => {
  const r = await dead(walk("/counted", "late"));
  assert.deepEqual([r.names, r.ours], [["late"], []]);
});

test("a menu that opens as the finger arrives has answered", async () => {
  assert.deepEqual((await dead(walk("/hover", "menu"))).names, []);
});

test("a changed field, a web component and a cookie are answers", async () => {
  assert.deepEqual((await dead(walk("/small", "plus", "all", "part", "cookie", "nothing"))).names, ["nothing"]);
});

test("a moving drawing may hold the answer, so nothing is claimed about buttons next to it", async () => {
  assert.deepEqual((await dead(walk("/draws", "colour"))).names, []);
});

test("what fails after squint refused a save is put down to squint, not to the site", async () => {
  const w = walk("/saves", "save", "after"), r = await dead(w);
  assert.deepEqual([r.names, r.ours.length], [[], 1]);
  const { sure, unsure } = sortFaults("s", [{ size: "ref", faults: r.faults }, { size: "tiny", faults: r.faults }], () => "x");
  assert.deepEqual([sure.length, unsure.length], [0, 1], JSON.stringify(r.faults));
});

test("the second look presses again, and strikes the report out when there is an answer this time", async () => {
  const again = async (path: string, name: string, was: Finding[]) => confirm(browser, walk(path, name), REFERENCE, was, () => undefined, () => undefined, dir, dir, (_, e) => { throw e; });
  const [found] = (await dead(walk("/quiet", "dead"))).silent;
  const [kept] = await again("/quiet", "dead", [found!]);
  assert.deepEqual([kept!.verdict, !!kept!.images?.after], ["real", true]);
  const [struck] = await again("/quiet", "mark", [found!]);
  assert.equal(struck!.verdict, "not-real");
});

test("what the browser reports is listed when two visits agree, without keys from the address and without the usual noise", async () => {
  const visits = await Promise.all([REFERENCE, TARGETS[0]!].flatMap((size) => [["/faults", "more"], ["/throws", "go"]].map(async ([path, name]) =>
    ({ size: size.name, path, faults: (await replay(browser, walk(path!, name!), size, dir)).faults }))));
  const titles = (path: string, some = visits) => sortFaults("s", some.filter((v) => v.path === path), () => "x");
  const all = titles("/faults").sure.map((f) => f[0]!.title);
  assert.deepEqual(all.sort(), ["Broken link: /nowhere answers 404", "Does not load: a picture, /gone.png (404)"], JSON.stringify(visits));
  // The page tried to post, so its missing data is only mentioned: the server may have wanted that first.
  assert.match(titles("/faults").unsure.join(), /api\/list/);
  assert.doesNotMatch(JSON.stringify(titles("/faults")), /secret|api\/me/);
  const code = titles("/throws");
  assert.deepEqual([code.sure.length, code.unsure.length, code.sure[0]!.length], [3, 0, 2], JSON.stringify(code));
  assert.deepEqual(code.sure.map((f) => /TypeError|1\.png|2\.png/.exec(f[0]!.title)?.[0]).sort(), ["1.png", "2.png", "TypeError"]);
  assert.doesNotMatch(JSON.stringify(code), /addEventListener/);
  const once = titles("/throws", visits.filter((v) => v.size === "ref"));
  assert.deepEqual([once.sure.length, once.unsure.length], [0, 3]);
});

test("a button pushed off the side of the screen gets its second look, and does not cost the other reports theirs", async () => {
  const w = walk("/pushed-out", "Next"), { blocked } = await replay(browser, w, TARGETS[0]!, dir);
  assert.match(blocked[0]?.title ?? "", /outside of the viewport/);
  const other = { ...blocked[0]!, id: "other", stop: 1, box: { x: 0, y: 0, w: 9, h: 9 } };
  w.stops[0]!.next = null;
  const seen = await confirm(browser, w, TARGETS[0]!, [...blocked, other], () => undefined, () => undefined, dir, dir, (_, e) => { throw e; });
  assert.deepEqual(seen.map((f) => f.verdict), ["real", "real"]);
});
