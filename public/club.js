(() => {
  const { request } = RiverAccount;
  const view = document.getElementById('clubView');
  const status = document.getElementById('clubStatus');
  const params = new URLSearchParams(location.search);
  const leagueCode = params.get('league');
  const reportId = params.get('report');
  const dimensionNames = { luck: '运气', strategy: '博弈', calculation: '算力', courage: '胆量', attack: '进攻', stability: '稳健' };
  const legacyDimensionNotes = {
    luck: '下注锁定后的实际分池与预期分池', strategy: '翻后弱牌主动施压并拿下底池', calculation: '在赔率明确时作出符合估算的跟注或弃牌',
    courage: '一次主动投入至少行动前筹码的四分之一', attack: '有加注权时主动下注或加注', stability: '整手主动投入不超过开手筹码的三分之一'
  };
  const previousDimensionNotes = {
    luck: '下注锁定后，实际拿到的争议底池份额高于或低于期望',
    strategy: '翻后用弱牌向一至两位可弃牌的对手施压，成功让对手弃牌',
    calculation: '赔率差距明显时，跟注有利的牌或弃掉不划算的牌',
    courage: '每手最大一次自愿投入占有效筹码的比例，投入一半即达该手最高值',
    attack: '有机会增加下注时主动下注或加注的频率',
    stability: '面对较贵且明显不划算的跟注时及时止损'
  };
  const dimensionNotes = {
    luck: '比较起手牌胜率和最终牌型。弃牌后也计算实际发出的公共牌，亲自组成稀有牌型另有加分',
    strategy: '弱牌施压的筹码期望，以及是否迫使仍在争池的对手主动弃牌',
    calculation: '实际选择的筹码期望离模型估计的最佳弃牌、跟注或下注尺寸有多远',
    courage: '胜率低于当前桌面平均胜率时，是否愿意投入有分量的有效筹码',
    attack: '有优势且可以继续做池时，比较实际下注的尺寸与期望收益；小额价值下注也计入机会，对手实际跟入另有加分',
    stability: '面对较贵的弱牌跟注及时止损。长期勉强跟注、放弃明显有利的机会或大输后追注会扣分'
  };
  let identity, lastRevision, leagueRequest = 0, busy = false;

  const content = children => children.flat(Infinity).filter(value => value != null);
  const display = (...children) => view.replaceChildren(...content(children));
  function el(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (value === false || value == null) continue;
      if (name === 'className') node.className = value;
      else node.setAttribute(name, value === true ? '' : value);
    }
    node.append(...content(children));
    return node;
  }
  const panel = (title, ...children) => el('section', { className: 'club-panel' }, el('h2', {}, title), children);
  const muted = text => el('p', { className: 'club-muted' }, text);
  const reportWarning = incomplete => incomplete ? el('p', { role: 'status' },
    '服务器有赛报未能载入，统计可能不完整。请联系开服者检查启动窗口中的文件提示。') : null;
  const date = stamp => new Date(stamp).toLocaleString('zh-CN', { hour12: false });
  const number = value => Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const signed = value => (value > 0 ? '+' : '') + number(value);
  const leagueUrl = code => '/club.html?league=' + encodeURIComponent(code);
  const reportUrl = id => '/club.html?report=' + encodeURIComponent(id);
  const tableUrl = id => '/?leagueMatch=' + encodeURIComponent(id);
  const states = { waiting: '等待开赛', running: '比赛进行中', completed: '已结算', interrupted: '已中断' };
  const personName = player => (RiverAvatars.get(player?.avatar).emoji + ' ' + (player?.name || '玩家'));
  const action = (text, handler, secondary = false) => {
    const button = el('button', { type: 'button', className: secondary ? 'club-secondary' : '' }, text);
    button.onclick = handler;
    return button;
  };
  const link = (text, href) => el('a', { href }, text);
  const buttonLink = (text, href, secondary = false) => el('a', { href, className: 'club-button' + (secondary ? ' club-secondary' : '') }, text);
  const badge = (text, accent = false) => el('span', { className: 'club-badge' + (accent ? ' club-badge-active' : '') }, text);
  const metric = (name, value) => el('div', { className: 'club-metric' }, el('span', {}, name), el('strong', {}, value));
  const field = (text, name, properties = {}) => el('label', {}, text, el('input', { name, required: true, ...properties }));
  const numeric = (text, name, value, min, max) => field(text, name, { type: 'number', value, min, max });
  const select = (text, name, options) => el('label', {}, text, el('select', { name },
    options.map(([value, title, selected]) => el('option', { value, selected }, title))));
  const list = rows => el('ul', { className: 'club-list' }, rows.map(row => el('li', {}, row)));
  const row = (...items) => el('div', { className: 'club-row' }, items);
  const grid = (...items) => el('div', { className: 'club-grid' }, items);
  function tell(message) { status.textContent = message; status.hidden = !message; }

  const leagueTabs = [
    ['overview', '概览'], ['rank', '榜单'], ['reports', '赛报'], ['teams', '队伍'], ['management', '管理']
  ];
  const rankTabs = [['rank', '个人积分'], ['team-rank', '团队积分'], ['operation-rank', '操作评分']];
  const pennant = () => el('span', { className: 'river-pennant', 'aria-hidden': 'true' }, '♦');
  const hashKey = () => location.hash.slice(1) || 'overview';
  const panelBuilders = new WeakMap();
  function buildPanel(panel) {
    const build = panelBuilders.get(panel);
    if (!build) return;
    panelBuilders.delete(panel);
    build();
  }
  function applyLeagueTabs() {
    const key = hashKey();
    const pane = rankTabs.some(([id]) => id === key) ? 'rank' : key;
    const panels = [...view.querySelectorAll('[data-league-panel]')];
    const active = panels.some(panel => panel.dataset.leaguePanel === pane) ? pane : 'overview';
    for (const panel of panels) {
      panel.hidden = panel.dataset.leaguePanel !== active;
      if (!panel.hidden) buildPanel(panel);
    }
    for (const link of view.querySelectorAll('[data-league-tab]')) {
      if (link.dataset.leagueTab === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const rank = active === 'rank' ? key : 'rank';
    for (const panel of view.querySelectorAll('[data-rank-panel]')) {
      panel.hidden = panel.dataset.rankPanel !== rank;
      if (!panel.hidden && active === 'rank') buildPanel(panel);
    }
    for (const link of view.querySelectorAll('[data-rank-tab]')) {
      if (link.dataset.rankTab === rank) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  function leagueTabLink(text, key, attributes = {}) {
    const node = el('a', { href: '#' + key, ...attributes }, text);
    node.addEventListener('click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const source = node.closest('[data-league-panel]');
      const fromTab = node.hasAttribute('data-league-tab') || node.hasAttribute('data-rank-tab');
      event.preventDefault();
      history.replaceState(null, '', '#' + key);
      applyLeagueTabs();
      if (source && !fromTab) {
        view.querySelector('.club-league-tabs [aria-current]')?.focus({ preventScroll: true });
        view.querySelector('.club-league-tabs')?.scrollIntoView({ block: 'nearest' });
      }
    });
    return node;
  }
  function leagueReportLink(text, matchId, tab) {
    const node = buttonLink(text, reportUrl(matchId) + '&from=' + tab, true);
    node.addEventListener('click', () => {
      const scroll = Math.round(window.scrollY);
      history.replaceState({ ...history.state, leagueScroll: scroll }, '');
      node.href = reportUrl(matchId) + '&from=' + tab + '&scroll=' + scroll;
    });
    return node;
  }
  function resumeLeagueScroll() {
    const value = params.get('scroll') ?? history.state?.leagueScroll;
    const scroll = Number(value);
    if (value != null && Number.isSafeInteger(scroll) && scroll >= 0) {
      requestAnimationFrame(() => window.scrollTo(0, scroll));
    }
  }
  window.addEventListener('hashchange', applyLeagueTabs);

  async function run(work) {
    if (busy) return;
    busy = true;
    view.setAttribute('aria-busy', 'true');
    tell('');
    try { await work(); }
    catch (error) { if (error.status === 401) location.reload(); else tell(error.message); }
    finally { view.setAttribute('aria-busy', 'false'); busy = false; }
  }

  function form(label, fields, handler) {
    const node = el('form', {}, fields, el('button', {}, label));
    node.onsubmit = event => {
      event.preventDefault();
      run(() => handler(Object.fromEntries(new FormData(node))));
    };
    return node;
  }

  async function mutate(action, fields = {}) {
    const result = await request('/api/league', { action, code: leagueCode, ...fields });
    if (result.deleted) location.replace(result.cleanupPending ? '/club.html?cleanup=pending' : '/club.html');
    else if (result.matchId) location.href = tableUrl(result.matchId);
    else if (result.code && (!leagueCode || action === 'join')) location.href = leagueUrl(result.code);
    else await showLeague(true);
  }

  async function showList() {
    if (!identity.leagues) { display(el('h1', {}, '联赛'), muted('联赛插件当前已关闭。')); return; }
    const [{ leagues }, { reports, incomplete }] = await Promise.all([request('/api/league'), request('/api/reports')]);
    const leagueNames = new Map(leagues.map(league => [league.code, league.name]));
    const history = reports.filter(report => report.leagueCode);
    const valid = history.filter(report => !report.voidReason);
    const net = valid.reduce((sum, report) => sum + report.bb, 0);
    const recentCode = history.find(report => leagueNames.has(report.leagueCode))?.leagueCode;
    const initialCode = recentCode || leagues.find(league => !league.endedAt)?.code || leagues[0]?.code;
    const initialLeague = initialCode ? await request('/api/league?code=' + encodeURIComponent(initialCode)) : null;
    const overview = el('div', {}, initialLeague ? leagueOverview(initialLeague) : null);
    const picker = initialLeague ? select('查看联赛战绩', 'overviewLeague', leagues.map(league =>
      [league.code, league.name, league.code === initialCode])) : null;
    if (picker) {
      const control = picker.querySelector('select');
      let displayed = initialCode;
      control.onchange = () => run(async () => {
        control.disabled = true;
        try {
          const league = await request('/api/league?code=' + encodeURIComponent(control.value));
          overview.replaceChildren(leagueOverview(league));
          displayed = league.code;
        } finally {
          control.value = displayed;
          control.disabled = false;
        }
      });
    }
    const results = history.map(report => el('article', { className: 'club-record' },
      el('div', {}, el('h3', {}, report.name || '联赛比赛'),
        el('small', {}, `${leagueNames.get(report.leagueCode) || '联赛'} · ${new Date(report.endedAt).toLocaleDateString('zh-CN')} · 出场 ${report.playerHands} 手`)),
      el('div', { className: 'club-record-actions' },
        badge(report.voidReason ? '已作废' : signed(report.bb) + ' BB', !report.voidReason && report.bb > 0),
        buttonLink('看赛报', reportUrl(report.id), true))));
    const cards = leagues.length ? [...leagues].sort((a, b) => Number(!!a.endedAt) - Number(!!b.endedAt)).map(league =>
      el('article', { className: 'club-league-card' },
        pennant(),
        el('div', {}, badge(league.endedAt ? '已结算' : '进行中', !league.endedAt),
          el('h3', {}, league.name),
          el('small', {}, `房间号 ${league.code}${league.owner === identity.profile.uid ? ' · 我主办' : ''}`)),
        buttonLink(league.endedAt ? '查看联赛' : '进入联赛', leagueUrl(league.code), !!league.endedAt))) :
      muted('还没有参加联赛。');
    display(el('header', { className: 'club-hero club-page-hero' }, pennant(), el('h1', {}, '联赛大厅')),
      reportWarning(incomplete),
      el('div', { className: 'club-dashboard' },
        el('section', { className: 'club-dashboard-stats', 'aria-label': '个人联赛战绩' },
          el('div', { className: 'club-dashboard-overview' },
            picker ? el('div', { className: 'club-overview-picker' }, picker) : null,
            initialLeague ? overview : panel('个人联赛战绩', el('div', { className: 'club-person' },
              el('span', { className: 'club-avatar', 'aria-hidden': 'true' }, RiverAvatars.get(identity.profile.avatar).emoji),
              el('strong', {}, identity.profile.name)),
            el('div', { className: 'club-metrics' }, metric('参赛场次', valid.length),
              metric('累计手数', valid.reduce((sum, report) => sum + report.playerHands, 0)), metric('净收益 BB', signed(net))))),
          el('div', { className: 'club-dashboard-history' },
            panel('参赛历史', results.length ? el('div', { className: 'club-card-list' }, results) : muted('完成联赛比赛后，赛报会出现在这里。')))),
        el('section', { className: 'club-dashboard-actions', 'aria-label': '联赛操作' },
          el('div', { className: 'club-launch-actions' }, buttonLink('创建联赛', '/club.html?new'), buttonLink('加入联赛', '/club.html?join', true)),
          panel('我的联赛', el('div', { className: 'club-card-list' }, cards)))));
  }

  const codeField = title => field(title, 'code', { inputmode: 'numeric', pattern: '[0-9]{8}', maxlength: 8, placeholder: '8 位数字' });

  function showCreate() {
    const create = form('创建联赛', [
      el('div', { className: 'club-form-grid' }, field('联赛名称', 'name', { maxlength: 40 }), codeField('联赛房间号')),
      muted('比赛按个人进行，组队成员的净收益同时计入团队榜。'),
      el('details', { className: 'club-details' }, el('summary', {}, '队伍和榜单设置'),
        el('div', { className: 'club-form-grid' }, numeric('队伍上限', 'teamCount', 16, 2, 16),
          numeric('每队名额', 'teamSize', 8, 1, 8),
          numeric('上榜最低场数', 'minMatches', 2, 1, 100)))
    ], values => mutate('create', { ...values, teamCount: +values.teamCount, teamSize: +values.teamSize,
      minMatches: +values.minMatches }));
    display(el('section', { className: 'club-form-page' }, buttonLink('返回联赛大厅', '/club.html', true),
      el('div', { className: 'club-panel' }, el('h1', {}, '创建联赛'), create)));
  }

  function showJoin() {
    const join = form('加入联赛', [codeField('联赛房间号')], values => mutate('join', values));
    display(el('section', { className: 'club-form-page' }, buttonLink('返回联赛大厅', '/club.html', true),
      el('div', { className: 'club-panel' }, el('h1', {}, '加入联赛'), join)));
  }

  function showInvite() {
    display(el('section', { className: 'club-form-page' },
      panel('联赛邀请', muted('联赛房间号 ' + leagueCode),
        action('加入联赛', () => run(() => mutate('join'))), buttonLink('返回联赛大厅', '/club.html', true))));
  }

  function standings(headers, rows, layout) {
    if (!rows.length) return muted('还没有可统计的计分场。');
    const rankClass = index => layout && ![0, 1, layout.score].includes(index) ? 'club-extra-column' : null;
    const table = el('div', { className: 'club-scroll', tabindex: 0 }, el('table', { className: 'club-table' },
      el('thead', {}, el('tr', {}, headers.map((text, index) => el('th', { scope: 'col', className: rankClass(index) }, text)))),
      el('tbody', {}, rows.map((cells, rowIndex) => el('tr', { 'data-current-player': layout?.highlight?.(rowIndex) ? 'true' : null },
        cells.map((value, index) => {
          const medal = index === 0 && typeof value === 'number' && value >= 1 && value <= 3;
          return el('td', { className: rankClass(index) }, medal
            ? el('span', { className: 'club-medal club-medal-' + value }, value) : value);
        }))))));
    if (!layout) return table;
    const toggle = action('显示详细列', () => {
      const expanded = table.classList.toggle('club-show-extra');
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? '收起详细列' : '显示详细列';
    }, true);
    toggle.classList.add('club-table-toggle');
    toggle.setAttribute('aria-expanded', 'false');
    return el('div', { className: 'club-compact-table' }, table, toggle);
  }

  function operationValue(rating) {
    return rating ? el('span', { className: 'club-operation-value' }, el('strong', {}, `${rating.score.toFixed(1)} 分`),
      rating.bonus ? badge(`逆风 +${rating.bonus.toFixed(1)}`, true) : null) : '—';
  }

  function operationBoard(players, league) {
    const season = Boolean(league);
    return panel(season ? '操作评分榜' : '本场操作评分',
      muted(season ? `按本届有效样本合并后评分。至少出赛 ${league.minMatches} 场适用的计分场才可排名。` : '满分 10.0，评价本场决策。'),
      players.some(player => player.operationRating) ? standings(
        ['排名', '玩家', '操作评分', season ? '计分场次' : '有效维度'], players.map(player => [
          player.operationPlace ?? (player.operationRating ? '待达标' : player.operationMatches === 0 ? '历史口径' : '样本不足'),
          personName(player), operationValue(player.operationRating), season ? player.operationMatches :
            player.operationRating ? `${player.operationRating.dimensions}/5` : '—'
        ]), season ? { score: 2, highlight: index => players[index].uid === identity.profile.uid } : null) : muted('还没有足够的新版操作样本。'),
      el('details', { className: 'club-details' }, el('summary', {}, '操作评分怎么算？'),
        muted('按五项操作的原始样本加权后换算为 0.0–10.0。算力 35%、稳健 30%、博弈 15%、进攻 15%、胆量 5%。至少三项有样本达标，包括算力和稳健。'),
        muted('基础分达到 8.8 且稳健或博弈达到 4 档时，牌运 1 档可加 0.6 分，2 档可加 0.3 分。10.0 封顶，同分并列。')));
  }

  function dimensionList(values) {
    return el('div', { className: 'club-dimensions' }, Object.entries(dimensionNames).map(([key, name]) => {
      const item = values[key];
      return el('div', {}, el('span', {}, name), el('strong', {}, item.score === null ? '样本不足' : item.score),
        el('small', {}, item.observed == null ? item.samples + ' 个样本' : `${item.observed}/${item.samples} 次符合条件`));
    }));
  }

  function radar(values, overview = false) {
    if (!overview && !Object.values(values).some(value => value.score !== null)) return null;
    const width = overview ? 260 : 300;
    const canvas = el('canvas', { className: 'club-radar', width, height: 250, 'aria-hidden': 'true' });
    const ctx = canvas.getContext('2d');
    const labels = Object.entries(dimensionNames);
    const point = (index, radius) => {
      const angle = index * Math.PI / 3 - Math.PI / 2;
      return [width / 2 + Math.cos(angle) * radius, 125 + Math.sin(angle) * radius];
    };
    function polygon(radii) {
      ctx.beginPath();
      radii.forEach((radius, index) => ctx.lineTo(...point(index, radius)));
      ctx.closePath();
    }
    ctx.strokeStyle = '#52685a';
    for (const radius of [19.2, 38.4, 57.6, 76.8, 96]) { polygon(Array(6).fill(radius)); ctx.stroke(); }
    const items = labels.map(([key]) => values[key].score);
    if (items.every(value => value !== null)) {
      polygon(items.map(value => value * 19.2));
      ctx.fillStyle = '#e4c98d42'; ctx.fill();
      ctx.strokeStyle = '#e4c98d'; ctx.stroke();
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = (overview ? 16 : 14) + 'px system-ui';
    labels.forEach(([, name], index) => {
      ctx.fillStyle = '#e6e9dc'; ctx.fillText(name, ...point(index, 115));
      if (items[index] === null) return;
      ctx.fillStyle = '#e4c98d'; ctx.beginPath(); ctx.arc(...point(index, items[index] * 19.2), 4, 0, Math.PI * 2); ctx.fill();
    });
    return canvas;
  }

  function dimensionsCard(player) {
    return panel(personName(player), muted(`${player.title || '称号待定'} · ${player.hands} 手${player.ratingVersion < 4 ? ' · 历史评分' : ''}`),
      Object.hasOwn(player, 'image') ? playerImageCard(player.image) : null, radar(player.values), dimensionList(player.values));
  }

  function playerImageCard(image) {
    const percent = value => value == null ? '—' : `${Number((100 * value).toFixed(1))}%`;
    const label = image ? (image.name ?? `样本不足（${image.preflopHands}/10 手）`) : '历史赛报未记录';
    return el('section', { className: 'club-player-image', 'aria-label': '本场玩家形象' },
      row(el('strong', {}, '本场玩家形象'), badge(label, !!image?.name)),
      image ? el('dl', {}, [['主动入池率', image.vpip], ['翻前加注率', image.pfr], ['翻后进攻率', image.postflopAggression], ['翻后跟注率', image.callRate]]
        .map(([name, value]) => el('div', {}, el('dt', {}, name), el('dd', {}, percent(value))))) : null);
  }

  function teamFlag(flag, eager = false) {
    const node = el('span', { className: 'team-flag', 'aria-hidden': 'true', 'data-flag': flag?.src ? 'image' : flag?.id || 'pine' });
    if (flag?.src) {
      const picture = el('img', { alt: '', decoding: 'async', loading: eager ? 'eager' : 'lazy' });
      picture.onerror = () => { picture.remove(); node.dataset.flag = 'pine'; };
      picture.src = flag.src;
      node.append(picture);
    }
    return node;
  }

  function teamIdentity(team, flags, eager = false) {
    return el('span', { className: 'club-team-name' }, teamFlag(flags.get(team.flagId), eager), el('span', {}, team.name));
  }

  function flagPicker(flags) {
    return el('fieldset', { className: 'team-flag-picker' }, el('legend', {}, '队伍旗帜'),
      el('div', {}, flags.map((flag, index) => el('label', { className: 'team-flag-choice' },
        el('input', { type: 'radio', name: 'flagId', value: flag.id, checked: index === 0 }),
        teamFlag(flag), el('span', {}, flag.name)))));
  }

  function leagueOverview(league, flags = new Map(league.flags.map(flag => [flag.id, flag]))) {
    const me = identity.profile.uid;
    const player = league.players.find(person => person.uid === me);
    const team = league.teams.find(team => team.members.includes(me));
    const values = player?.values || Object.fromEntries(Object.keys(dimensionNames).map(key => [key, { score: null }]));
    const previous = league.matches.filter(match => match.status === 'completed' && match.myResult?.hands > 0).slice(-3).reverse();
    const knockoutCount = player && !player.knockoutMatches ? '—' : number(player?.knockouts ?? 0);
    const unit = league.format === 'points:2' ? ' BB' : ' 分';
    const points = value => [el('span', { className: value > 0 ? 'club-positive' : value < 0 ? 'club-negative' : null }, signed(value)),
      el('small', { className: 'club-overview-unit' }, unit)];
    const rankLink = leagueCode ? leagueTabLink('看完整榜单 →', 'rank') : link('看完整榜单 →', leagueUrl(league.code) + '#rank');
    return el('section', { className: 'club-player-overview', 'aria-label': '我的联赛战绩' },
      el('header', { className: 'club-overview-heading' }, el('h2', {}, '我的联赛战绩'),
        rankLink),
      el('div', { className: 'club-metrics club-overview-kpis' },
        metric('个人排名', player?.place ? `第 ${player.place} 名` : el('small', {}, `上榜需 ${league.minMatches} 场`)),
        metric('场均积分', player?.matches ? points(player.average) : '—'),
        metric('操作评分', player?.operationRating ? [player.operationRating.score.toFixed(1),
          el('small', { className: 'club-overview-unit' }, ' / 10'),
          player.operationRating.bonus ? badge(`逆风 +${player.operationRating.bonus.toFixed(1)}`, true) : null] : '—'),
        metric('参赛场次', player?.matches ?? 0)),
      el('div', { className: 'club-overview-grid' },
        el('div', { className: 'club-overview-chart' },
          el('div', { className: 'club-overview-profile' },
            el('span', { className: 'club-avatar', 'aria-hidden': 'true' }, RiverAvatars.get(identity.profile.avatar).emoji),
            el('div', {}, el('strong', {}, identity.profile.name), el('small', {}, player?.title || '称号待定')),
            el('div', { className: 'club-overview-team' }, el('small', {}, '所属队伍'), team ? teamIdentity(team, flags, true) : el('span', {}, '未加入队伍'))),
          el('div', { className: 'club-overview-chart-heading' }, el('h3', {}, '赛季六维'),
            el('small', {}, Object.values(values).some(item => item.score === null) ? '1–5 分 · — 样本不足' : '1–5 分')),
          radar(values, true),
          el('dl', { className: 'club-overview-dimensions' }, Object.entries(dimensionNames).map(([key, name]) => {
            const score = values[key].score;
            return el('div', {}, el('dt', {}, name),
              el('dd', { 'aria-label': score === null ? '样本不足' : null }, score ?? '—'));
          }))),
        el('div', { className: 'club-overview-results' },
          el('div', { className: 'club-overview-recent' },
            el('div', { className: 'club-overview-heading' }, el('h3', {}, '近期赛果'),
              leagueCode ? leagueTabLink('全部赛报 →', 'reports') : link('全部赛报 →', leagueUrl(league.code) + '#reports')),
            previous.length ? list(previous.map(match => [
              leagueCode ? leagueReportLink(match.name, match.id, 'overview') : buttonLink(match.name, reportUrl(match.id), true),
              el('span', { className: match.voidReason ? 'club-muted' : match.myResult.bb < 0 ? 'club-negative' : 'club-positive' },
                match.voidReason ? '已作废' : signed(match.myResult.bb) + ' BB',
                !match.voidReason && match.myResult.mvp ? badge('MVP', true) : null,
                !match.voidReason && match.myResult.knockouts > 0 ? badge('击杀 ' + match.myResult.knockouts) : null)
            ])) : muted('完成比赛后在这里查看赛果。')),
          el('div', { className: 'club-metrics club-overview-totals' },
            metric('赛季积分', points(player?.points ?? 0)),
            metric('MVP 次数', player?.mvps ?? 0), metric('击杀数', knockoutCount)),
          el('div', { className: 'club-overview-operation' },
            leagueCode ? leagueTabLink('赛季操作评分', 'operation-rank') : link('赛季操作评分', leagueUrl(league.code) + '#operation-rank'),
            player?.operationPlace ? badge(`第 ${player.operationPlace} 名`, true) : null))),
      el('details', { className: 'club-details' }, el('summary', {}, '统计口径'),
        muted('单场净收益 BB 最高的参赛者获得 MVP，并列者共享。淘汰赛中，独赢出局者最后参与的底池可记一次击杀。击杀自本版开始累计。')));
  }

  function teamsView(league, flags) {
    const me = identity.profile.uid;
    const members = new Map(league.members.map(member => [member.uid, member]));
    const mine = league.teams.find(team => team.members.includes(me));
    const editing = !league.endedAt && !league.matches.some(match => ['waiting', 'running'].includes(match.status));
    const tiles = league.teams.map(team => {
      const roster = list(team.members.map(uid => personName(members.get(uid)) + (uid === team.captain ? ' · 队长' : '')));
      const requests = editing && team.captain === me && team.requests.length ? list(team.requests.map(uid => row(
        personName(members.get(uid)), action('同意', () => run(() => mutate('approveTeam', { teamId: team.id, uid, accept: true }))),
        action('拒绝', () => run(() => mutate('approveTeam', { teamId: team.id, uid, accept: false })), true)))) : null;
      const apply = editing && !mine && team.members.length < league.teamSize
        ? team.requests.includes(me) ? muted('等待队长审批') : action('申请加入', () => run(() => mutate('requestTeam', { teamId: team.id }))) : null;
      const leave = editing && mine === team ? league.locked.includes(me) ? muted('已锁定本届队伍') :
        action('退出队伍', () => run(() => mutate('leaveTeam')), true) : null;
      return panel(teamIdentity(team, flags), muted(`${team.members.length}/${league.teamSize} 人`), roster, requests, apply, leave);
    });
    if (editing && !mine && league.teams.length < league.teamCount) {
      tiles.push(panel('创建队伍', form('成为队长', [field('队名', 'name', { maxlength: 40 }), flagPicker(league.flags)],
        values => mutate('createTeam', values))));
    }
    return el('section', {}, el('h2', {}, `队伍 ${league.teams.length}/${league.teamCount}`), grid(tiles));
  }

  function showTeamRank(league, flags) {
    const teams = new Map(league.teams.map(team => [team.id, team]));
    const highlight = index => teams.get(league.teamStandings[index].id)?.members.includes(identity.profile.uid);
    if (league.format === 'points:2') {
      return panel('团队积分榜', standings(['排名', '队伍', '参赛场数', '场均积分 BB', '累计积分 BB', '净收益筹码', '队伍 MVP'],
        league.teamStandings.map(team => [team.place || '待达标', teamIdentity(teams.get(team.id) || team, flags), team.matches, number(team.average),
          number(team.points), number(team.profit), team.mvp.map(player => player.name).join('、') || '—']), { score: 3, highlight }));
    }
    return panel('团队积分榜', standings(['排名', '队伍', '场数', '对阵胜/平/负', '场均分', '总分', '净收益 BB', '队伍 MVP'],
      league.teamStandings.map(result => [result.place || '待达标', teamIdentity(teams.get(result.id) || result, flags), result.matches, `${result.wins}/${result.draws}/${result.losses}`,
        number(result.average), number(result.points), number(result.bb), result.mvp.map(player => player.name).join('、') || '—']), { score: 4, highlight }),
    el('details', { className: 'club-details' }, el('summary', {}, '交锋记录与 MVP 数据'), list(league.teamStandings.map(team =>
      [el('strong', {}, team.name), muted(Object.entries(team.headToHead).map(([id, value]) => `对 ${teams.get(id)?.name} ${value.matches} 次、${number(value.points)} 分`).join(' · ') || '暂无交锋'),
        team.mvp.map(player => muted(`${player.name} · ${player.matches} 场 / ${player.hands} 手 · ${number(player.bb)} BB · ${number(player.bb100)} BB/100`))]))));
  }

  function ratingHelp(version = 4, luckVersion = 3) {
    const notes = version === 1 ? legacyDimensionNotes : version === 2 ? previousDimensionNotes : dimensionNotes;
    const luckNote = luckVersion >= 2
      ? '按手牌与最后实际发出的公共牌组成的牌型计分。弃牌仍计入，至少发出翻牌才有样本。两组公共牌取平均，个人稀有牌型另有加分'
      : notes.luck;
    return el('details', { className: 'club-details' }, el('summary', {}, '六维评分口径'),
      list(Object.entries(dimensionNames).map(([key, name]) => name + ' · ' + (key === 'luck'
        ? luckNote + (luckVersion >= 3 ? '。暗三条、顺子或更强的个人牌型在同一底池摊牌输给更大的牌会扣分' : '')
        : notes[key]))),
      muted(version >= 4 ? '每项按 1–5 档显示。累计至少打过 10 手，且该项有 5 手样本才出分。5 档至少需要 12 手该项样本。称号看各项在同一档内的表现、相对特点和样本数。只有牌运样本时显示牌运称号。胜率和筹码期望为模型估算。' :
        version === 3 ? '历史成绩以整数显示，保留当时的评分口径和称号。胜率和筹码期望为模型估算。' :
        '每项 1–5 分，至少打过 10 手且该项有 5 次适用机会才显示。胜率为模型估算。'));
  }

  function matchRoom(league, match) {
    const member = league.members.find(person => person.uid === match.owner);
    const waiting = match.status === 'waiting';
    const seats = match.seats || [];
    const readyCount = seats.filter(seat => seat.ready).length;
    return el('section', { className: 'club-match club-panel' },
      el('div', { className: 'club-match-top' },
        el('div', {}, badge(states[match.status], waiting),
          el('h2', {}, match.name), muted(`房间号 ${match.code} · 房主 ${member?.name || '玩家'}`)),
        metric(waiting ? '已准备' : '在线玩家', waiting ? `${readyCount} / ${seats.length}` : match.seats?.length ?? match.participantCount)),
      waiting && seats.length ? el('details', { className: 'club-details', 'data-open-key': 'seats' },
        el('summary', {}, '查看入座玩家'),
        el('div', { className: 'club-seat-list', 'aria-label': '等待房玩家' }, seats.map(seat =>
        el('div', { className: 'club-seat-chip' }, el('span', { 'aria-hidden': 'true' }, RiverAvatars.get(seat.avatar).emoji),
          el('div', {}, el('strong', {}, seat.name), el('small', {}, seat.host ? '房主' : seat.ready ? '已准备' : '未准备')))))) : null);
  }

  function enterMatchAction(match) {
    const uid = identity.profile.uid;
    const joined = match.owner === uid || match.seats?.some(seat => seat.uid === uid);
    return buttonLink(joined ? '返回比赛房' : '加入比赛房', tableUrl(match.id));
  }

  function openMatchAction() {
    const errorText = el('p', { className: 'club-negative', role: 'alert', hidden: true });
    const dialog = el('dialog', { className: 'club-modal', 'aria-labelledby': 'clubOpenMatchTitle' },
      el('h2', { id: 'clubOpenMatchTitle' }, '创建比赛房'),
      form('创建比赛房', [field('比赛名称（可选）', 'name', { required: false, maxlength: 40, autofocus: true })],
        async values => {
          errorText.hidden = true;
          try { await mutate('open', values); }
          catch (error) {
            if (error.status === 401) throw error;
            errorText.textContent = error.message;
            errorText.hidden = false;
          }
        }), errorText,
      action('取消', () => dialog.close(), true));
    return [action('创建比赛房', () => {
      tell('');
      errorText.hidden = true;
      dialog.showModal();
    }), dialog];
  }

  function matchManagement(league, active, owner) {
    const cancel = active ? panel('当前比赛', action('中止比赛', () => {
      if (confirm('中止这场比赛并关闭牌桌？')) run(() => mutate('cancel'));
    }, true)) : null;
    const eligible = league.matches.filter(match => match.status === 'completed' && !match.voidReason).reverse();
    const voidable = owner && !league.endedAt && eligible.length ? panel('赛报管理', list(eligible.map(match =>
      row(el('strong', {}, match.name), action('作废', () => {
        const reason = prompt('作废会撤回本场联赛币，已花费的部分从后续奖励中抵扣。请输入公开的作废原因');
        if (reason?.trim()) run(() => mutate('void', { matchId: match.id, reason }));
      }, true))))) : null;
    return [cancel, voidable, owner && !active ? leagueManagement(league) : null];
  }

  function leagueManagement(league) {
    if (!league.endedAt) return panel('主办方操作', action('结算联赛', () => {
      if (confirm('结算后冻结积分榜、操作评分榜和队伍名单，继续吗？')) run(() => mutate('finish'));
    }, true));
    const remove = action('删除联赛', () => {
      if (confirm(`删除「${league.name}」？联赛、队伍、积分榜和该联赛的比赛赛报将永久删除，并从参赛者的历史记录中移除。`)) {
        run(() => mutate('delete'));
      }
    }, true);
    remove.classList.add('club-danger');
    return panel('主办方操作', remove);
  }

  async function showLeague(force = false) {
    const id = ++leagueRequest;
    const params = new URLSearchParams({ code: leagueCode });
    if (!force && lastRevision) params.set('since', lastRevision);
    const league = await request('/api/league?' + params);
    if (id !== leagueRequest || !league.code || !force && (busy || view.querySelector('dialog[open]') || view.contains(document.activeElement) &&
        document.activeElement.matches('input, select, textarea'))) return;
    lastRevision = league.revision;
    const me = identity.profile.uid;
    const owner = league.owner === me;
    const flags = new Map(league.flags.map(flag => [flag.id, flag]));
    const active = league.matches.find(match => ['waiting', 'running'].includes(match.status));
    const netPoints = league.format === 'points:2';
    const canCancel = !!active && (owner || active.owner === me);
    const matchPanel = active ? matchRoom(league, active) : null;
    const history = () => panel('比赛记录', league.matches.length ? list([...league.matches].reverse().map(match => {
      const text = match.voidReason ? '已作废 · ' + match.voidReason : states[match.status];
      const teamResult = league.ledger.find(entry => entry.id === match.id)?.teams || [];
      const description = teamResult.map(team => {
        const name = league.teams.find(row => row.id === team.id)?.name;
        return netPoints ? `${name} ${number(team.points)} BB` : `${name} ${number(team.bb)} BB / ${number(team.points)} 分`;
      }).join(' · ');
      const personalResult = match.myResult && !match.voidReason ? el('span', {
        className: match.myResult.bb < 0 ? 'club-negative' : 'club-positive'
      }, signed(match.myResult.bb) + ' BB') : null;
      return el('div', { className: 'club-report-row' },
        el('div', {}, el('strong', {}, match.name),
          el('small', {}, text + (match.hands == null ? '' : ` · ${match.hands} 手`)),
          description ? muted(description) : null),
        row(personalResult, match.status === 'completed' ? leagueReportLink('查看赛报', match.id, 'reports') : null));
    })) : muted('尚无比赛。'));
    const personal = () => panel('个人积分榜', standings(['排名', '玩家', '场数', '手数', netPoints?'场均积分 BB':'场均分',
      netPoints?'累计积分 BB':'总分', '净收益筹码', ...(netPoints?[]:['净收益 BB']), 'BB/100'],
      league.players.map(player => [player.place || '待达标', personName(player), player.matches, player.hands,
        number(player.average), number(player.points), number(player.profit), ...(netPoints?[]:[number(player.bb)]), number(player.bb100)]),
        { score: 4, highlight: index => league.players[index].uid === me }));
    const expanded = new Set([...view.querySelectorAll('details[open]')].map(node =>
      node.dataset.openKey || node.querySelector('summary').textContent));
    const detailedRanks = new Set([...view.querySelectorAll('.club-show-extra')].map(node => node.closest('[data-rank-panel]')?.dataset.rankPanel));
    const operations = () => {
      const rowsByUid = new Map(league.players.map(player => [player.uid, player]));
      const board = operationBoard(league.operationOrder.map(uid => rowsByUid.get(uid)), league);
      board.id = 'operation-rank';
      return board;
    };
    const invite = league.endedAt ? null : action('复制联赛邀请', async () => {
        const url = new URL(leagueUrl(league.code), location.origin).href;
        try { await navigator.clipboard.writeText(url); tell('邀请链接已复制'); }
        catch { prompt('复制联赛邀请链接', url); }
      }, true);
    const hasManagement = owner || canCancel;
    const ratingDetails = () => {
      if (!league.players.length) return null;
      const mine = league.players.find(player => player.uid === me);
      const details = el('details', { className: 'club-details club-panel' }, el('summary', {}, '联赛六维与称号'),
        ratingHelp(mine?.ratingVersion, mine?.luckVersion), muted('联赛分别累计不同口径的运气样本，历史赛报保留当时的评分口径。'));
      details.addEventListener('toggle', () => {
        if (details.open && !details.querySelector('.club-grid')) details.append(grid(league.players.map(dimensionsCard)));
      });
      return details;
    };
    function restorePanels(root) {
      for (const details of root.querySelectorAll('details')) {
        if (expanded.has(details.dataset.openKey || details.querySelector('summary').textContent)) details.open = true;
      }
    }
    function lazy(attributes, build) {
      const element = el('div', attributes);
      panelBuilders.set(element, () => {
        element.append(...content([build()]));
        restorePanels(element);
        if (detailedRanks.has(element.dataset.rankPanel)) element.querySelector('.club-table-toggle')?.click();
      });
      return element;
    }
    const focusedTab = document.activeElement?.getAttribute('data-league-tab') ?? document.activeElement?.getAttribute('data-rank-tab');
    display(el('header', { className: 'club-season-head' },
      el('div', { className: 'club-season-top' },
        el('div', { className: 'club-season-title' }, pennant(), el('div', {},
          badge(league.endedAt ? '已结算' : '进行中', !league.endedAt), el('h1', {}, league.name))),
        el('div', { className: 'club-season-actions' },
          el('a', { className: 'club-button club-secondary', href: '/hands.html?league=' + encodeURIComponent(league.code) }, '本联赛收藏'),
          invite, league.endedAt ? null : active ? enterMatchAction(active) : openMatchAction())),
      reportWarning(league.reportsIncomplete), matchPanel),
      el('nav', { className: 'club-league-tabs', 'aria-label': '本联赛导航' },
        leagueTabs.filter(([key]) => key !== 'management' || hasManagement)
          .map(([key, label]) => leagueTabLink(label, key, { 'data-league-tab': key }))),
      el('div', { 'data-league-panel': 'overview', hidden: true }, leagueOverview(league, flags)),
      el('div', { 'data-league-panel': 'rank', hidden: true }, el('header', { className: 'club-rank-heading' },
        el('h2', {}, '赛季榜单'), muted(`上榜至少 ${league.minMatches} 场 · ${netPoints?'每 1 BB 计 1 分':`每场至少 ${league.minHands} 手`}`)),
        el('nav', { className: 'club-rank-tabs', 'aria-label': '榜单类别' },
          rankTabs.map(([key, label]) => leagueTabLink(label, key, { 'data-rank-tab': key }))),
        lazy({ 'data-rank-panel': 'rank' }, () => [personal(), ratingDetails()]),
        lazy({ 'data-rank-panel': 'team-rank' }, () => showTeamRank(league, flags)),
        lazy({ 'data-rank-panel': 'operation-rank' }, operations)),
      lazy({ 'data-league-panel': 'reports', hidden: true }, history),
      lazy({ 'data-league-panel': 'teams', hidden: true }, () => teamsView(league, flags)),
      hasManagement ? lazy({ 'data-league-panel': 'management', hidden: true }, () => matchManagement(league, canCancel ? active : null, owner)) : null);
    applyLeagueTabs();
    restorePanels(view);
    if (focusedTab) {
      view.querySelector(`[data-league-tab="${focusedTab}"], [data-rank-tab="${focusedTab}"]`)?.focus({ preventScroll: true });
    }
    if (id === 1) resumeLeagueScroll();
  }

  async function showReport() {
    const report = await request('/api/reports?id=' + encodeURIComponent(reportId));
    const rules = report.rules;
    const net = standings(['名次', '玩家', '手数', '起始筹码', '结束筹码', '未还贷款', '净收益', 'BB', report.scoringVersion===2?'个人积分 BB':'个人积分'],
      report.players.map(player => [player.place, personName(player), player.hands, number(player.initial), number(player.chips),
        number(player.debt), number(player.profit), number(player.bb), number(player.points)]),
      { score: 6, highlight: index => report.players[index].uid === identity.profile.uid });
    const deck = { short: '短牌', standard: '标准牌', auto: '按人数自动选择牌制' };
    const blinds = { short: '随牌制', auto: '随牌制', ante: '全员底注', position: '下家 1 倍盲注', standard: '标准大小盲' };
    const originTab = params.get('from');
    const originScroll = Number(params.get('scroll'));
    const back = report.leagueCode && identity.leagues ? leagueUrl(report.leagueCode)
      + (['overview', 'reports'].includes(originTab) && Number.isSafeInteger(originScroll) && originScroll >= 0 ? '&scroll=' + originScroll : '')
      + (originTab === 'reports' ? '#reports' : '') : null;
    display(el('header', { className: 'club-hero club-report-heading' },
      el('div', { className: 'club-page-hero' }, pennant(), el('h1', {}, report.name || '牌局赛报')),
      muted(`${date(report.endedAt)} · ${report.hands} 手 · ${deck[rules.deckMode]} · ${blinds[rules.blindMode]} · 大盲 ${rules.bigBlind}${rules.allInBB==null?"":" · 每手封顶 "+rules.allInBB+" BB"} · ${rules.allowBuyIn ? rules.buyInThreshold == null ? '可贷款买入' : `筹码低于 ${rules.buyInThreshold} 可买入` : '淘汰制'}`),
      report.voidReason ? muted('本场已作废 · ' + report.voidReason) :
        report.leagueCoins!=null ? muted('我的联赛币 +'+report.leagueCoins+' · 本场每净赚 '+report.leagueCoinBB+' BB 获 1 枚') : null,
      back ? buttonLink('返回所属联赛', back, true) : null),
      panel('赛果', net), report.ratingVersion >= 4 ? operationBoard([...report.players].sort((a, b) =>
        (a.operationPlace ?? Infinity) - (b.operationPlace ?? Infinity))) : null,
      ratingHelp(report.ratingVersion, report.luckVersion ?? 1), report.players.some(player => player.image) ?
        el('details', { className: 'club-details' }, el('summary', {}, '玩家形象怎么算？'),
          muted('至少有 10 手手动翻前操作才定型。入池率按翻前自愿投入计算，牌桌人数越少，判定「紧」的入池率上限越高。盲注、底注、免费过牌和超时操作不算主动入池。'),
          muted('翻后进攻率看下注和加注占付费行动的比例，翻后跟注率看面对下注时的跟注比例。岩石很少入池或入池偏紧且少主动进攻。紧凶入池有选择但常进攻，松凶入池宽也常进攻。松弱经常入池但较少进攻，其中翻后多次面对下注且经常跟注者记为跟注站。')) : null,
      grid(report.players.map(dimensionsCard)));
  }

  async function showProfile() {
    const { reports, incomplete } = await request('/api/reports');
    const profile = identity.profile;
    const settings = form('保存个人资料', [field('昵称', 'name', { value: profile.name, maxlength: 32 }),
      select('头像', 'avatar', RiverAvatars.items.map(item => [item.id, item.emoji + ' ' + item.name, item.id === profile.avatar]))], async values => {
      identity = await request('/api/me', values);
      await showProfile();
      tell('个人资料已保存');
    });
    const passwordFields = [['当前数字密码', 'current'], ['新数字密码', 'password'], ['确认密码', 'confirmation']]
      .map(([text, name]) => field(text, name, { type: 'password', inputmode: 'numeric', pattern: '[0-9]+', maxlength: 128,
        autocomplete: name === 'current' ? 'current-password' : 'new-password' }));
    const password = form('更新密码', passwordFields, async values => {
      await request('/api/account/password', values);
      password.reset(); tell('密码已更新');
    });
    display(el('header', { className: 'club-hero club-report-heading' },
      el('div', { className: 'club-page-hero' }, el('span', { className: 'club-avatar', 'aria-hidden': 'true' }, RiverAvatars.get(profile.avatar).emoji),
        el('h1', {}, '个人档案')), muted(`账号 ${identity.account} · UID ${profile.uid}`)),
      grid(panel('昵称与头像', settings), panel('登录设置', password, action('退出个人账号', () => run(async () => {
        await request('/api/account/logout', {});
        location.replace('/account.html');
      }), true))),
      panel('我的赛报', reportWarning(incomplete), reports.length ? list(reports.map(report => row(link(report.name || '普通牌局', reportUrl(report.id)),
        el('small', {}, `${date(report.endedAt)} · ${report.hands} 手 · 净收益 ${number(report.profit)}${report.voidReason ? ' · 已作废' : ''}`)))) : muted('打完并结算一场后，就能在这里查看赛报。')));
  }

  run(async () => {
    try {
      identity = window.RiverBoot?.identity || await request('/api/me');
      document.getElementById('leagueNav').hidden = !identity.leagues;
      if (!reportId) document.getElementById(params.has('profile') ? 'profileNav' : 'leagueNav').setAttribute('aria-current', 'page');
      if (reportId) await showReport();
      else if (params.has('profile')) await showProfile();
      else if (identity.leagues && params.has('new')) showCreate();
      else if (identity.leagues && params.has('join')) showJoin();
      else if (leagueCode && identity.leagues) {
        try { await showLeague(true); }
        catch (error) {
          if (error.status !== 404 || !/^[0-9]{8}$/.test(leagueCode)) throw error;
          showInvite();
          return;
        }
        async function refresh() {
          try {
            if (!document.hidden && !busy) await showLeague();
          } catch (error) {
            if (error.status === 401) location.reload();
            else if (error.status === 404) location.replace('/club.html');
          } finally {
            setTimeout(refresh, 2000);
          }
        }
        setTimeout(refresh, 2000);
      } else {
        await showList();
        if (params.get('cleanup') === 'pending') {
          tell('联赛已移除。部分文件暂时无法清理，服务器下次启动时会重试。');
          history.replaceState(null, '', '/club.html');
        }
      }
    } catch (error) {
      display(el('h1', {}, '页面暂不可用'));
      throw error;
    }
  });
})();
