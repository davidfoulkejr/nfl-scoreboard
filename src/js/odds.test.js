import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import APIService from './apiService.js';
import ScoreboardView from './scoreboard.js';
import GameDetailView from './gameDetail.js';

afterEach(() => mock.restoreAll());

function game(state = 'in') {
  return {
    id: '123',
    competitions: [
      {
        status: {
          type: { state, description: 'Game', completed: state === 'post' },
          displayClock: '5:00',
          period: 3,
        },
        competitors: [
          { homeAway: 'home', team: { abbreviation: 'BUF' } },
          { homeAway: 'away', team: { abbreviation: 'BAL' } },
        ],
        venue: {
          fullName: 'Stadium',
          address: { city: 'Buffalo', state: 'NY' },
        },
      },
    ],
  };
}

function line() {
  return {
    details: 'BUF -3',
    overUnder: 54.5,
    homeTeamOdds: {
      favorite: true,
      team: { $ref: 'team-reference' },
    },
  };
}

test('loads retained odds for live and final games, sharing cached requests', async () => {
  const fetch = mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ pickcenter: [line()] }),
  }));
  const api = new APIService();
  const live = game('in');
  const final = game('post');

  assert.deepEqual(
    await Promise.all([api.loadGameOdds(live), api.loadGameOdds(final)]),
    [true, true]
  );
  assert.equal(fetch.mock.callCount(), 1);
  assert.match(fetch.mock.calls[0].arguments[0], /summary\?event=123$/);
  for (const event of [live, final]) {
    const odds = event.competitions[0].odds[0];
    assert.equal(odds.details, 'BUF -3');
    assert.equal(odds.overUnder, 54.5);
    assert.equal(odds.homeTeamOdds.team.abbreviation, 'BUF');
  }
});

test('does not request summaries for scheduled games or existing odds', async () => {
  const fetch = mock.method(globalThis, 'fetch');
  const api = new APIService();
  const live = game();
  live.competitions[0].odds = [line()];

  assert.equal(await api.loadGameOdds(game('pre')), false);
  assert.equal(await api.loadGameOdds(live), false);
  assert.equal(fetch.mock.callCount(), 0);
});

test('games with no retained odds remain displayable without invented lines', async () => {
  mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({}),
  }));
  const event = game('post');
  assert.equal(await new APIService().loadGameOdds(event), false);
  assert.equal(event.competitions[0].odds, undefined);
  const html = ScoreboardView.prototype.createGameDetailsHTML.call(
    {},
    event.competitions[0],
    event.competitions[0].status
  );
  assert.doesNotMatch(html, /betting-odds/);
});

test('failed and offline requests are logged and can be retried', async () => {
  const warn = mock.method(console, 'warn', () => {});
  const fetch = mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ pickcenter: [line()] }),
  }));
  fetch.mock.mockImplementationOnce(
    async () => ({
      ok: false,
      status: 503,
      statusText: 'Unavailable',
    }),
    0
  );
  fetch.mock.mockImplementationOnce(
    async () => ({
      ok: true,
      json: async () => ({ offline: true }),
    }),
    1
  );
  const api = new APIService();
  const event = game();

  assert.equal(await api.loadGameOdds(event), false);
  assert.equal(await api.loadGameOdds(event), false);
  assert.equal(await api.loadGameOdds(event), true);
  assert.equal(warn.mock.callCount(), 2);
});

for (const state of ['pre', 'in', 'post']) {
  test(`renders spread and total in both views for ${state} games`, () => {
    const event = game(state);
    const competition = event.competitions[0];
    competition.odds = [{ details: 'BUF -3', overUnder: 0 }];
    const scoreboard = Object.create(ScoreboardView.prototype);
    const card = scoreboard.createGameDetailsHTML(
      competition,
      competition.status
    );
    const detail = Object.create(GameDetailView.prototype);
    detail.currentGame = event;
    detail.elements = { gameInfo: {} };
    detail.renderGameInfo();
    const info = detail.elements.gameInfo.innerHTML;

    for (const html of [card, info]) {
      assert.match(html, /BUF -3/);
      assert.doesNotMatch(html, /undefined/);
      if (state === 'pre') {
        assert.doesNotMatch(html, /pregame/);
      } else {
        assert.match(html, /pregame/);
      }
    }
    assert.match(card, /class="odds-value">0</);
    assert.match(info, /Over\/Under: 0</);
    if (state === 'in') assert.match(card, /5:00 - 3rd/);
  });
}
