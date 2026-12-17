// Run with Node, Playwright and Chrome installed: node --test tests/online.test.cjs
// Uses real public room discovery and relay servers with a fresh temporary room.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const {join} = require("node:path");
const {chromium} = require("playwright");

for (const blockDirect of [false, true]) {
  test(blockDirect ? "invite with no direct route" : "direct invite", async t => {
    const browser = await chromium.launch({channel:"chrome"});
    t.after(() => browser.close());
    const url = "http://127.0.0.1/tank-wars/";
    const errors = [];
    let relayCount = 0;

    async function player(address) {
      const page = await browser.newPage();
      page.setDefaultTimeout(25000);
      page.on("pageerror", error => errors.push(error.message));
      page.on("websocket", socket => {
        if (new URL(socket.url()).hostname !== "router.metapage.io") return;
        relayCount++;
        socket.on("framesent", ({payload}) => {
          if (!Buffer.isBuffer(payload) || payload.includes('"k":')) errors.push("Unencrypted relay frame");
        });
      });
      await page.route(url + "**", route => route.fulfill({
        path:join(__dirname, "..", "index.html"), contentType:"text/html; charset=utf-8"
      }));
      await page.addInitScript(block => {
        // Leave the system clipboard untouched. Exercise the game's copy button.
        Object.defineProperty(navigator, "clipboard", {value:{
          async writeText(text) { window.invitation = text; }
        }});
        if (!block) return;
        // Suppress all direct ICE candidates while preserving real signaling.
        window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
          construct(Target, [config]) {
            return new Target({...config, iceTransportPolicy:"relay"});
          }
        });
      }, blockDirect);
      await page.goto(address);
      return page;
    }

    const host = await player(url);
    await host.click("#online");
    await host.click("[data-room=create]");
    await host.click("[data-room=invite]");
    const invite = await host.evaluate(() => window.invitation);
    assert.match(invite, /#room=\d{6}$/);
    const guest = await player(invite);
    assert.equal(await guest.inputValue("#roomPin"), invite.slice(-6));
    await guest.click("#joinNow");
    await host.waitForSelector("[data-room=start]");
    await guest.waitForSelector(".roomStatus.connected");
    assert.equal(relayCount, blockDirect ? 2 : 0);
    await host.click("[data-room=start]");
    const players = [host, guest];
    await Promise.all(players.map(page => page.waitForSelector("#game:visible")));
    for (const [index, player] of players.entries()) {
      await player.click("#fire:enabled");
      const games = await Promise.all(players.map(async page => {
        const handle = await page.waitForFunction(count => {
          const game = JSON.parse(sessionStorage.getItem("tw.duel3"))?.game;
          return game?.log.length === count && game;
        }, index + 1);
        return handle.jsonValue();
      }));
      assert.deepEqual(games[0], games[1]);
    }
    await guest.click("#pause");
    await guest.click("[data-do=quit]");
    await guest.click("[data-do=home]");
    await host.waitForSelector(".roomStatus.offline");
    assert.match(await host.textContent(".roomStatus"), /opponent left/);
    assert.deepEqual(errors, []);
  });
}
