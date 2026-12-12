(() => {
  'use strict';
  const endpoint = '/api/hand-collections';
  const { request } = window.RiverAccount;
  const node = id => document.getElementById(id);
  const list = node('handsList');
  const status = node('handsStatus');
  const league = node('handsLeague');
  const date = node('handsDate');
  const more = node('handsMore');
  const initialLeague = new URLSearchParams(location.search).get('league');
  const moment = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  const numbers = new Intl.NumberFormat('zh-CN');
  const streetNames = { pre_flop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌' };
  let offset = null;
  let generation = 0;

  function el(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function cards(values) {
    const row = el('span', '', 'hands-cards');
    for (const { suit, rank } of values) {
      const face = ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' })[rank] || rank;
      const card = el('span', face + '♠♥♣♦'[suit], suit % 2 ? 'hands-card hands-card-red' : 'hands-card');
      row.append(card);
    }
    return row;
  }

  function showBoards(boards, start = 0, end) {
    const block = el('div', '', 'hands-boards');
    boards.forEach((board, index) => {
      const part = board.slice(start, end);
      if (!part.length) return;
      const row = el('div', '', 'club-row');
      if (boards.length > 1) row.append(el('small', '第 ' + (index + 1) + ' 组'));
      row.append(cards(part));
      block.append(row);
    });
    if (!block.childElementCount) block.append(el('small', '未发公共牌'));
    return block;
  }

  function details(hand, card, notePreview) {
    const wrapper = el('div', '', 'hands-detail');
    const players = new Map(hand.players.map(player => [player.id, player]));
    const awardText = awards => awards.filter(row => row.amount > 0)
      .map(row => (players.get(row.seatId)?.name || '玩家') + ' ' + numbers.format(row.amount)).join('、');
    const boards = el('section', '', 'hands-detail-panel');
    boards.append(el('h3', '公共牌'), showBoards(hand.boards));
    const result = el('section', '', 'hands-detail-panel');
    result.append(el('h3', '分池结果'));
    hand.pots.forEach((pot, index) => {
      const potName = index === 0 ? '主池' : '边池 ' + index;
      result.append(el('p', potName + ' ' + numbers.format(pot.amount) + ' · ' + awardText(pot.awards)));
      for (const run of pot.boards || []) {
        result.append(el('p', '第 ' + (run.index + 1) + ' 组 · ' + (awardText(run.awards) || '无分配'), 'club-muted'));
      }
    });
    wrapper.append(boards, result);
    const hands = el('section', '', 'hands-detail-panel');
    hands.append(el('h3', '手牌'));
    for (const player of hand.players) {
      const mine = player.id === hand.ownSeat;
      const row = el('div', '', 'club-row hands-player');
      row.append(el('span', [player.name + (mine ? '（你）' : ''), player.position].filter(Boolean).join(' · ')));
      const values = mine ? hand.ownCards : player.cards;
      row.append(values.length ? cards(values) : el('small', '未公开'));
      if (player.folded) row.append(el('small', '已弃牌'));
      hands.append(row);
    }
    wrapper.append(hands);

    const timeline = el('section', '', 'hands-detail-panel');
    timeline.append(el('h3', '逐街操作'));
    Object.entries(hand.streets).forEach(([key, events], index) => {
      const street = el('details', '', 'hands-street');
      street.open = index === 0;
      street.append(el('summary', streetNames[key]));
      if (index > 0) street.append(showBoards(hand.boards, index === 1 ? 0 : index + 1, index + 2));
      if (events.length) {
        const lines = el('ol', '', 'hands-events');
        for (const event of events) {
          const line = el('li');
          line.append(el('span', event.text), el('small', '底池 ' + numbers.format(event.pot)));
          lines.append(line);
        }
        street.append(lines);
      } else street.append(el('p', '这一街没有下注操作', 'club-muted'));
      timeline.append(street);
    });
    wrapper.append(timeline);

    const form = el('form', '', 'hands-note');
    const label = el('label', '我的备注');
    const input = el('input');
    input.maxLength = 160;
    input.placeholder = '记下这手精彩在哪里';
    input.value = hand.note;
    label.append(input);
    const actions = el('div', '', 'club-row');
    const save = el('button', '保存备注', 'club-secondary');
    const remove = el('button', '取消收藏', 'club-danger');
    remove.type = 'button';
    const feedback = el('p', '', 'club-muted');
    feedback.setAttribute('role', 'status');
    actions.append(save, remove);
    form.append(label, actions, feedback);
    function mutate(action, fields, success) {
      save.disabled = remove.disabled = true;
      feedback.textContent = '';
      request(endpoint, { action, id: hand.id, ...fields }).then(success)
        .catch(error => { feedback.textContent = error.message; })
        .finally(() => { save.disabled = remove.disabled = false; });
    }
    form.onsubmit = event => {
      event.preventDefault();
      mutate('note', { note: input.value }, ({ note }) => {
        input.value = note;
        notePreview.textContent = note;
        notePreview.hidden = !note;
        feedback.textContent = '备注已保存';
      });
    };
    remove.onclick = () => {
      if (!window.confirm('取消收藏后，这手牌和备注会从收藏夹移除。')) return;
      mutate('delete', {}, () => {
        card.remove();
        load();
      });
    };
    wrapper.append(form);
    return wrapper;
  }

  function summary(hand) {
    const card = el('article', '', 'club-panel hands-item');
    const header = el('div', '', 'hands-item-head');
    const title = el('div');
    title.append(el('h2', (hand.matchName || '房间 ' + hand.room) + ' · 第 ' + hand.number + ' 手'),
      el('small', moment.format(hand.endedAt) + ' · ' + (hand.variant === 'short' ? '短牌' : '标准德扑')));
    header.append(title, el('strong', '总底池 ' + numbers.format(hand.pot)));
    const note = el('p', hand.note, 'hands-note-preview club-muted');
    note.hidden = !hand.note;
    const open = el('details', '', 'hands-open');
    open.append(el('summary', '查看手牌与操作'));
    open.addEventListener('toggle', async () => {
      if (!open.open || open.childElementCount > 1) return;
      const loading = el('p', '正在读取手牌…', 'club-muted');
      open.append(loading);
      try { loading.replaceWith(details(await request(endpoint + '?id=' + hand.id), card, note)); }
      catch (error) {
        loading.textContent = error.message;
        open.addEventListener('toggle', () => loading.remove(), { once: true });
      }
    });
    card.append(header, el('p', '赢得底池 · ' + (hand.winners.join('、') || '无分配')), note, open);
    return card;
  }

  async function load(append = false) {
    const ticket = ++generation;
    const selected = league.value;
    const query = new URLSearchParams();
    if (selected) query.set('league', selected);
    if (date.value) {
      const [year, month, day] = date.value.split('-').map(Number);
      query.set('start', new Date(year, month - 1, day).getTime());
      query.set('end', new Date(year, month - 1, day + 1).getTime());
    }
    if (append && offset !== null) query.set('offset', offset);
    if (!append) {
      list.replaceChildren();
      more.hidden = true;
    }
    more.disabled = true;
    list.setAttribute('aria-busy', 'true');
    status.textContent = '正在读取收藏…';
    try {
      const data = await request(endpoint + '?' + query);
      if (ticket !== generation) return;
      const options = new Map(data.leagues);
      if (selected && !options.has(selected)) options.set(selected, '联赛 ' + selected);
      league.replaceChildren(new Option('全部手牌', ''), ...[...options].map(([code, name]) => new Option(name, code)));
      league.value = selected;
      node('handsTitle').textContent = selected ? '本联赛收藏' : '我的手牌';
      const back = node('handsBackLeague');
      back.hidden = !selected;
      if (selected) back.href = '/club.html?league=' + encodeURIComponent(selected);
      list.append(...data.items.map(summary));
      status.textContent = list.childElementCount ? '' : selected || date.value ? '没有符合筛选条件的收藏。' : '还没有收藏。在手牌结算或本场记录中点「收藏这手」即可保存。';
      if (data.incomplete) status.textContent = '部分收藏暂时无法载入，请联系开服者检查服务器的文件提示。';
      offset = data.next;
      more.hidden = offset === null;
    } catch (error) {
      if (ticket === generation) status.textContent = error.message;
    } finally {
      if (ticket === generation) {
        more.disabled = false;
        list.setAttribute('aria-busy', 'false');
      }
    }
  }

  if (/^\d{8}$/.test(initialLeague)) {
    league.add(new Option('联赛 ' + initialLeague, initialLeague));
    league.value = initialLeague;
  }
  league.onchange = date.onchange = () => load();
  node('handsReset').onclick = () => {
    league.value = date.value = '';
    load();
  };
  more.onclick = () => load(true);
  load();
})();
