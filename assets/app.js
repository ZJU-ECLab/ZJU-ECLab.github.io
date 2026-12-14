/* ECLab News. Uses the public manifest and issue JSON published by ECLab-News. */
(function () {
  'use strict';

  var DATA_BASE = 'https://6563-eclab-progress-d9gm1x6ro276d951a-1341393791.tcb.qcloud.la/journal/v1/';
  var DEFAULT_ACCENT = 'hsl(22, 55%, 43%)';
  var EDITION_LABELS = { weekly: '周刊', monthly: '月刊' };
  var SEARCH_PAGE_SIZE = 24;
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var view = document.getElementById('journal-view');
  var archiveTools = document.getElementById('archive-tools');
  var archiveQuery = document.getElementById('archive-query');
  var archiveClear = document.getElementById('archive-clear');
  var yearFilter = document.getElementById('archive-year');
  var monthFilter = document.getElementById('archive-month');
  var archiveReset = document.getElementById('archive-reset');
  var editionButtons = archiveTools.querySelectorAll('[data-edition]');
  var issueAppbar = document.getElementById('issue-appbar');
  var issueSearch = document.getElementById('issue-search');
  var searchClear = document.getElementById('search-clear');

  var manifestRequest;
  var issueRequests = Object.create(null);
  var archiveIssues = [];
  var editionFilter = '';
  var archiveLimit = SEARCH_PAGE_SIZE;
  var archiveScroll = 0;
  var searchTimer;
  var searchRevision = 0;
  var routeRevision = 0;
  var issueController;

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      if (key === 'text') node.textContent = attrs[key];
      else node.setAttribute(key, attrs[key]);
    });
    (children || []).forEach(function (child) {
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function val(record, key, fallback) {
    var value = record[key] == null ? '' : String(record[key]).trim();
    return value && value !== '0' ? value : (fallback || '');
  }

  function normalized(text) {
    return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function doiText(text) {
    return text.trim().replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, '');
  }

  function httpUrl(text) {
    if (!text) return '';
    try {
      var url = new URL(text);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch (_) {
      return '';
    }
  }

  function paperDoi(article) {
    var doi = doiText(val(article, 'doi'));
    if (!doi && /^(https?:\/\/(?:dx\.)?doi\.org\/)/i.test(val(article, 'url'))) {
      doi = doiText(article.url);
    }
    return /^10\.\d{4,9}\/\S+$/i.test(doi) ? doi : '';
  }

  function paperCategories(article) {
    var categories = (val(article, 'category') || val(article, 'matched_keywords')).split(',');
    var labels = categories.map(function (category) {
      var label = category.trim();
      if (label === label.toUpperCase()) return label;
      return label[0].toUpperCase() + label.slice(1).toLowerCase();
    }).filter(Boolean);
    return Array.from(new Set(labels));
  }

  function makePapers(articles) {
    var seen = new Set();
    var papers = [];
    articles.forEach(function (article) {
      if (String(article.summary).trim() === '0') return;
      var title = val(article, 'title');
      var doi = paperDoi(article);
      var key = normalized(doi || title);
      if (!key || seen.has(key)) return;
      seen.add(key);

      var journal = val(article, 'journal');
      var categories = paperCategories(article);
      var searchText = ['authors', 'publish_info', 'summary', 'keywords', 'abstract',
        'matched_keywords', 'url'].map(function (field) { return val(article, field); });
      searchText.push(title, doi, journal, categories.join(' '));

      papers.push({
        article: article,
        key: key,
        title: title || '标题信息缺失',
        searchTitle: normalized(title),
        searchText: normalized(searchText.join(' ')),
        doi: doi,
        journal: journal,
        categories: categories,
        recommended: article.recommended === true
      });
    });
    return papers;
  }

  // Full calendar months are the monthly editions in the published manifest.
  function issuePeriod(issue) {
    var label = val(issue, 'label').split('_');
    var start = val(issue, 'start') || label[0];
    var end = val(issue, 'end') || label[1] || start;
    var lastDay;
    var edition = 'weekly';
    if (/^\d{4}-\d{2}-01$/.test(start)) {
      lastDay = new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)), 0)).getUTCDate();
      if (end === start.slice(0, 8) + lastDay) edition = 'monthly';
    }
    return { start: start, end: end, edition: edition };
  }

  function monthNumber(date) {
    if (!/^\d{4}-\d{2}/.test(date)) return NaN;
    return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
  }

  function coveredMonths(issue, period) {
    var first = monthNumber(period.start);
    var last = monthNumber(period.end);
    if (!Number.isFinite(first) && issue.year && issue.month) first = issue.year * 12 + Number(issue.month) - 1;
    if (!Number.isFinite(first)) return [];
    var months = [];
    if (!Number.isFinite(last)) last = first;
    for (var month = first; month <= Math.max(first, last); month++) {
      months.push({ year: String(Math.floor(month / 12)), month: String(month % 12 + 1) });
    }
    return months;
  }

  function fetchJSON(path) {
    return fetch(DATA_BASE + path, { cache: 'no-cache', signal: AbortSignal.timeout(20000) })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      });
  }

  function loadManifest() {
    if (!manifestRequest) {
      manifestRequest = fetchJSON('manifest.json').then(function (manifest) {
        return (manifest.issues || []).filter(function (issue) { return issue.label; }).map(function (issue) {
          var period = issuePeriod(issue);
          return { data: issue, period: period, months: coveredMonths(issue, period) };
        }).sort(function (a, b) {
          return b.period.start.localeCompare(a.period.start);
        });
      }).catch(function (error) {
        manifestRequest = null;
        throw error;
      });
    }
    return manifestRequest;
  }

  function loadIssue(label) {
    // Reuse completed and in-flight requests across searches and issue visits.
    if (!issueRequests[label]) {
      issueRequests[label] = fetchJSON('issues/' + encodeURIComponent(label) + '.json').then(function (issue) {
        if (!Array.isArray(issue.articles)) throw new Error('Invalid issue');
        return { data: issue, papers: makePapers(issue.articles) };
      }).catch(function (error) {
        delete issueRequests[label];
        throw error;
      });
    }
    return issueRequests[label];
  }

  function issueHref(label, paperKey) {
    return '#/issue/' + encodeURIComponent(label) + (paperKey ? '?article=' + encodeURIComponent(paperKey) : '');
  }

  function statusMessage(text, busy, retry) {
    var message = el('div', { class: 'state-msg' });
    if (busy) message.appendChild(el('div', { class: 'm3-loader', 'aria-hidden': 'true' }));
    message.appendChild(el('p', { text: text, role: 'status' }));
    if (retry) {
      var button = el('button', { class: 'outline-button', text: '重试', type: 'button' });
      button.addEventListener('click', retry);
      message.appendChild(button);
    }
    return message;
  }

  function linkArrow(external) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', external ? 'external-arrow' : 'link-arrow');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', '17');
    svg.setAttribute('height', '17');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    var path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', external ? 'M7 17 17 7M7 7h10v10' : 'M5 12h14m-7-7 7 7-7 7');
    svg.appendChild(path);
    return svg;
  }

  function populateSelect(select, label, options, format) {
    var selected = select.value;
    select.replaceChildren(el('option', { value: '', text: label }));
    options.forEach(function (option) {
      select.appendChild(el('option', { value: option, text: format ? format(option) : option }));
    });
    select.value = options.indexOf(selected) !== -1 ? selected : '';
  }

  function uniqueValues(values) {
    return Array.from(new Set(values.filter(Boolean)));
  }

  function searchTerms(query) {
    var clean = normalized(doiText(query));
    return clean ? clean.split(' ') : [];
  }

  function matchesPaper(paper, terms) {
    return terms.every(function (term) { return paper.searchText.indexOf(term) !== -1; });
  }

  function highlightPattern(terms) {
    if (!terms.length) return null;
    var escaped = uniqueValues(terms).sort(function (a, b) {
      return b.length - a.length;
    }).map(function (term) {
      return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    });
    return new RegExp(escaped.join('|'), 'giu');
  }

  function highlightText(node, text, pattern) {
    node.textContent = text;
    if (!pattern) return;

    var pieces = [];
    var offset = 0;
    pattern.lastIndex = 0;
    var match;
    while ((match = pattern.exec(text))) {
      if (match.index > offset) pieces.push(text.slice(offset, match.index));
      pieces.push(el('mark', { text: match[0] }));
      offset = pattern.lastIndex;
    }
    if (!pieces.length) return;
    if (offset < text.length) pieces.push(text.slice(offset));
    node.replaceChildren.apply(node, pieces);
  }

  function paperTag(filter, value, label) {
    return el('button', {
      type: 'button',
      class: 'paper-tag paper-tag--' + filter,
      'data-filter': filter,
      'data-value': value,
      'aria-pressed': 'false',
      'aria-label': label ? label + '：' + value : value,
      text: value
    });
  }

  // One disclosure per paper is shared by an issue and the archive search.
  function renderPaper(paper, source, pattern) {
    var article = paper.article;
    var header = el('header', { class: 'paper-head' });
    if (source) {
      var meta = el('div', { class: 'paper-meta' });
      if (paper.journal) meta.appendChild(el('span', { text: paper.journal }));
      if (paper.recommended) meta.appendChild(el('span', { class: 'recommended', text: '推荐阅读' }));
      if (meta.childNodes.length) header.appendChild(meta);
    }
    header.appendChild(el(source ? 'h3' : 'h2', { class: 'paper-title', text: paper.title }));
    if (!source) {
      var tags = el('div', { class: 'paper-tags' });
      if (paper.journal) tags.appendChild(paperTag('journal', paper.journal, '期刊'));
      if (paper.recommended) tags.appendChild(paperTag('recommended', '推荐阅读'));
      paper.categories.forEach(function (category) {
        tags.appendChild(paperTag('topic', category, '主题'));
      });
      if (tags.childNodes.length) header.appendChild(tags);
    }

    var links = el('div', { class: 'paper-links' });
    var url = paper.doi ? 'https://doi.org/' + paper.doi.split('/').map(encodeURIComponent).join('/') :
      httpUrl(val(article, 'url'));
    if (url) {
      links.appendChild(el('a', { class: 'paper-doi', href: url, target: '_blank', rel: 'noopener' }, [
        paper.doi ? 'DOI ' + paper.doi : '阅读原文',
        linkArrow(true)
      ]));
    }
    if (source) {
      var edition = EDITION_LABELS[source.period.edition];
      links.appendChild(el('a', {
        class: 'paper-issue-link',
        href: issueHref(source.data.label, paper.key)
      }, [edition + ' · ' + issueLabel(source), linkArrow()]));
    }
    if (links.childNodes.length) header.appendChild(links);

    var fields = [
      ['作者', val(article, 'authors')],
      ['发表信息', val(article, 'publish_info')],
      ['关键词', val(article, 'keywords')],
      ['主题', paper.categories.join(' · ')],
      ['原文摘要', val(article, 'abstract', '暂无原文摘要。')]
    ];
    var information = el('dl', { class: 'paper-information' });
    fields.forEach(function (field) {
      if (!field[1]) return;
      information.appendChild(el('div', {}, [
        el('dt', { text: field[0] }),
        el('dd', { text: field[1] })
      ]));
    });
    var details = el('details', { class: 'paper-details' }, [
      el('summary', {}, [
        el('span', { class: 'summary-closed', text: '摘要与详情' }),
        el('span', { class: 'summary-open', text: '收起详情' })
      ]),
      information
    ]);

    var node = el('article', { class: 'paper' }, [
      header,
      el('p', { class: 'paper-summary', text: val(article, 'summary', '暂无中文概要。') }),
      details
    ]);
    if (pattern) highlightPaper(node, pattern);
    return node;
  }

  function highlightPaper(paper, pattern) {
    paper.querySelectorAll('.paper-title, .paper-meta span:first-child, .paper-tag, .paper-summary, .paper-information dd')
      .forEach(function (node) { highlightText(node, node.textContent, pattern); });
  }

  // ── Archive ──

  function updateMonthOptions() {
    var months = [];
    archiveIssues.forEach(function (issue) {
      issue.months.forEach(function (date) {
        if (!yearFilter.value || date.year === yearFilter.value) months.push(date.month);
      });
    });
    populateSelect(monthFilter, '全部月份', uniqueValues(months).sort(function (a, b) { return a - b; }),
      function (month) { return month + ' 月'; });
  }

  function issueLabel(issue) {
    var start = issue.period.start;
    if (issue.period.edition === 'monthly' && /^\d{4}-\d{2}/.test(start)) {
      return start.slice(0, 4) + ' 年 ' + Number(start.slice(5, 7)) + ' 月';
    }
    return val(issue.data, 'title', issue.data.label).replace(/^东西情报\s+/, '');
  }

  function issueCard(issue) {
    var data = issue.data;
    var meta = [];
    if (issue === archiveIssues[0]) meta.push('最新一期');
    if (data.count != null) meta.push(data.count + ' 篇');
    if (data.recommended_count) meta.push('推荐 ' + data.recommended_count + ' 篇');
    var card = el('a', { class: 'issue-card reveal', href: issueHref(data.label) }, [
      el('span', { class: 'ic-title', text: issueLabel(issue) }),
      el('span', { class: 'ic-meta', text: meta.join(' · ') }),
      linkArrow()
    ]);
    if (data.accent_color) card.style.setProperty('--issue-color', data.accent_color);
    return card;
  }

  function renderIssueGroups(issues) {
    var grid = el('div', { class: 'edition-groups' });
    Object.keys(EDITION_LABELS).forEach(function (edition) {
      var group = issues.filter(function (issue) { return issue.period.edition === edition; });
      if (!group.length) return;
      grid.appendChild(el('section', { class: 'edition-group', 'aria-labelledby': 'edition-' + edition }, [
        el('div', { class: 'edition-title' }, [
          el('h3', { id: 'edition-' + edition, text: EDITION_LABELS[edition] }),
          el('span', { class: 'issue-meta', text: group.length + ' 期' })
        ]),
        el('div', { class: 'issue-grid' }, group.map(issueCard))
      ]));
    });
    view.replaceChildren(grid);
    initReveal();
  }

  function searchArchive(issues, terms, current, onProgress) {
    var next = 0;
    var completed = 0;
    var issuesWithMatches = [];
    var failed = 0;

    function worker() {
      if (!current() || next >= issues.length) return Promise.resolve();
      var index = next++;
      return loadIssue(issues[index].data.label).then(function (issue) {
        if (current()) {
          issuesWithMatches[index] = issue.papers.filter(function (paper) {
            return matchesPaper(paper, terms);
          });
        }
      }, function () {
        failed++;
      }).then(function () {
        completed++;
        if (current()) onProgress(completed);
        return worker();
      });
    }

    var workers = issues.slice(0, 6).map(worker);
    return Promise.all(workers).then(function () {
      if (!current()) return null;
      var best = new Map();
      var query = terms.join(' ');
      issuesWithMatches.forEach(function (papers, index) {
        var source = issues[index];
        papers.forEach(function (paper) {
          var score = 0;
          if (paper.key === query) score += 5;
          if (paper.searchTitle.indexOf(query) !== -1) score += 3;
          if (source.period.edition === 'weekly') score++;
          var previous = best.get(paper.key);
          if (!previous || previous.score < score) {
            best.set(paper.key, { paper: paper, source: source, score: score, index: index });
          }
        });
      });
      var hits = Array.from(best.values()).sort(function (a, b) {
        return b.score - a.score || a.index - b.index;
      });
      return { hits: hits, failed: failed };
    });
  }

  function showSearchResults(result, issueCount, terms) {
    var hits = result.hits;
    var message = issueCount - result.failed + ' 期中找到 ' + hits.length + ' 篇文献';
    var header = el('div', { class: 'results-heading' }, [
      el('h3', { text: '搜索结果' }),
      el('p', { class: 'issue-meta', role: 'status', text: message })
    ]);
    var list = el('div', { class: 'paper-list archive-results' });
    var more = el('button', { class: 'outline-button load-more', type: 'button', text: '查看更多' });
    var pattern = highlightPattern(terms);
    var offset = 0;

    function appendResults() {
      var next = Math.min(hits.length, archiveLimit);
      var fragment = document.createDocumentFragment();
      for (var i = offset; i < next; i++) {
        fragment.appendChild(renderPaper(hits[i].paper, hits[i].source, pattern));
      }
      list.appendChild(fragment);
      offset = next;
      more.hidden = next >= hits.length;
      more.textContent = '查看更多（剩余 ' + (hits.length - next) + ' 篇）';
    }

    more.addEventListener('click', function () {
      var firstNew = offset;
      archiveLimit += SEARCH_PAGE_SIZE;
      appendResults();
      if (more.hidden) {
        list.children[firstNew].tabIndex = -1;
        list.children[firstNew].focus();
      }
    });

    view.replaceChildren(header);
    if (result.failed) {
      view.appendChild(statusMessage(result.failed + ' 期暂时无法加载。', false, function () {
        refreshArchive(false);
      }));
    }
    if (!hits.length && !result.failed) {
      view.appendChild(statusMessage('没有匹配的文献。可换个关键词或清除筛选。'));
    }
    if (hits.length) {
      view.appendChild(list);
      view.appendChild(more);
      appendResults();
    }
  }

  function refreshArchive(restoreScroll) {
    var revision = ++searchRevision;
    var generation = routeRevision;
    var hash = window.location.hash;
    var terms = searchTerms(archiveQuery.value);
    archiveClear.hidden = !archiveQuery.value;
    archiveReset.hidden = !(editionFilter || yearFilter.value || monthFilter.value);
    var issues = archiveIssues.filter(function (issue) {
      if (editionFilter && issue.period.edition !== editionFilter) return false;
      if (!yearFilter.value && !monthFilter.value) return true;
      return issue.months.some(function (date) {
        return (!yearFilter.value || date.year === yearFilter.value) &&
          (!monthFilter.value || date.month === monthFilter.value);
      });
    });

    function current() {
      return revision === searchRevision && generation === routeRevision && hash === window.location.hash;
    }
    function restore() {
      if (restoreScroll && archiveScroll) window.scrollTo(0, archiveScroll);
    }

    if (!issues.length) {
      view.replaceChildren(statusMessage('没有符合筛选条件的期刊。'));
      return;
    }
    if (!terms.length) {
      renderIssueGroups(issues);
      restore();
      return;
    }

    var loading = statusMessage('正在搜索往期文献…', true);
    var progress = el('span', { class: 'search-progress', 'aria-hidden': 'true', text: '0 / ' + issues.length + ' 期' });
    loading.appendChild(progress);
    view.replaceChildren(loading);
    searchArchive(issues, terms, current, function (completed) {
      progress.textContent = completed + ' / ' + issues.length + ' 期';
    }).then(function (result) {
      if (!result || !current()) return;
      showSearchResults(result, issues.length, terms);
      restore();
    });
  }

  function setEditionFilter(type) {
    editionFilter = type;
    editionButtons.forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.dataset.edition === editionFilter));
    });
  }

  function requestArchiveRefresh(wait) {
    window.clearTimeout(searchTimer);
    searchRevision++;
    archiveLimit = SEARCH_PAGE_SIZE;
    archiveClear.hidden = !archiveQuery.value;
    if (wait && searchTerms(archiveQuery.value).length) {
      view.replaceChildren(statusMessage('正在搜索往期文献…', true));
      searchTimer = window.setTimeout(function () { refreshArchive(false); }, 250);
    } else refreshArchive(false);
  }

  editionButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      setEditionFilter(button.dataset.edition);
      requestArchiveRefresh(false);
    });
  });
  yearFilter.addEventListener('change', function () {
    updateMonthOptions();
    requestArchiveRefresh(false);
  });
  monthFilter.addEventListener('change', function () { requestArchiveRefresh(false); });
  archiveReset.addEventListener('click', function () {
    yearFilter.value = '';
    updateMonthOptions();
    monthFilter.value = '';
    setEditionFilter('');
    requestArchiveRefresh(false);
    editionButtons[0].focus();
  });
  archiveQuery.addEventListener('input', function (event) {
    if (!event.isComposing) requestArchiveRefresh(true);
  });
  archiveQuery.addEventListener('compositionend', function () { requestArchiveRefresh(true); });
  archiveClear.addEventListener('click', function () {
    archiveQuery.value = '';
    archiveQuery.focus();
    requestArchiveRefresh(false);
  });
  document.getElementById('archive-search').addEventListener('submit', function (event) {
    event.preventDefault();
    requestArchiveRefresh(false);
  });

  function renderHome(isCurrent) {
    document.title = '东西情报 · ECLab News';
    setAccent();
    loadManifest().then(function (issues) {
      if (!isCurrent()) return;
      archiveIssues = issues;
      var years = [];
      issues.forEach(function (issue) {
        issue.months.forEach(function (date) { years.push(date.year); });
      });
      populateSelect(yearFilter, '全部年份', uniqueValues(years).sort().reverse(),
        function (year) { return year + ' 年'; });
      updateMonthOptions();
      archiveTools.hidden = false;
      refreshArchive(true);
    }).catch(function () {
      if (!isCurrent()) return;
      view.replaceChildren(statusMessage('暂时无法加载期刊存档。', false, function () { route(); }));
    });
  }

  // ── Issue reader ──

  function filterField(name, options, placeholder) {
    var select = el('select', { class: 'filter-select' });
    populateSelect(select, placeholder, options);
    return el('label', { class: 'reader-field' }, [el('span', { text: name }), select]);
  }

  function renderIssueList(issue, targetKey) {
    var data = issue.data;
    var period = issuePeriod(data);
    var meta = [EDITION_LABELS[period.edition]];
    if (period.start && period.end) meta.push(period.start + ' – ' + period.end);
    meta.push(issue.papers.length + ' 篇文献');
    var heading = el('h1', { class: 'issue-title', text: val(data, 'title', data.label), tabindex: '-1' });
    var back = el('a', { class: 'back-link', href: '#/' }, [linkArrow(), '返回期刊存档']);
    var head = el('header', { class: 'issue-heading' }, [
      back, heading, el('p', { class: 'issue-meta', text: meta.join(' · ') })
    ]);

    var topics = [];
    issue.papers.forEach(function (paper) {
      topics = topics.concat(paper.categories);
    });
    var topicField = filterField('主题', uniqueValues(topics).sort(), '全部主题');
    var journalField = filterField('期刊', uniqueValues(issue.papers.map(function (paper) {
      return paper.journal;
    })).sort(), '全部期刊');
    var topic = topicField.querySelector('select');
    var journal = journalField.querySelector('select');
    var filterSelects = { topic: topic, journal: journal };
    var recommendedCount = issue.papers.filter(function (paper) { return paper.recommended; }).length;
    var recommended = el('input', { type: 'checkbox' });
    var reset = el('button', { type: 'button', class: 'quiet-button', text: '清除筛选', hidden: '' });
    var filters = el('div', { class: 'reader-filters', role: 'group', 'aria-label': '筛选本期文献' }, [
      topicField, journalField,
      el('div', { class: 'reader-filter-actions' }, [
        el('label', { class: 'recommended-filter' }, [recommended, '只看推荐（' + recommendedCount + '）']),
        reset
      ])
    ]);
    recommended.parentElement.hidden = !recommendedCount;

    var count = el('p', { class: 'reader-count issue-meta', role: 'status', tabindex: '-1' });
    var list = el('div', { class: 'paper-list' });
    var empty = el('p', { class: 'state-msg', text: '没有符合条件的文献。', hidden: '' });
    var ordered = issue.papers.slice().sort(function (a, b) {
      return Number(b.recommended) - Number(a.recommended);
    });
    var target;
    var cards = ordered.map(function (paper) {
      var node = renderPaper(paper);
      if (paper.key === targetKey) target = node;
      list.appendChild(node);
      return { paper: paper, node: node, tags: node.querySelectorAll('.paper-tag'), query: '' };
    });
    var results = el('section', { class: 'reader-results', 'aria-label': '本期文献' }, [count, list, empty]);

    function tagIsActive(tag) {
      var filter = tag.dataset.filter;
      if (filter === 'recommended') return recommended.checked;
      return filterSelects[filter].value === tag.dataset.value;
    }

    function update(moveToResults) {
      var terms = searchTerms(issueSearch.value);
      var query = terms.join(' ');
      var pattern = highlightPattern(terms);
      var visible = 0;
      cards.forEach(function (entry) {
        var paper = entry.paper;
        var show = (!recommended.checked || paper.recommended) &&
          (!journal.value || journal.value === paper.journal) &&
          (!topic.value || paper.categories.indexOf(topic.value) !== -1) && matchesPaper(paper, terms);
        entry.node.hidden = !show;
        if (!show) return;
        visible++;
        entry.tags.forEach(function (tag) {
          tag.setAttribute('aria-pressed', String(tagIsActive(tag)));
        });
        if (entry.query !== query) {
          highlightPaper(entry.node, pattern);
          entry.query = query;
        }
      });
      searchClear.hidden = !issueSearch.value;
      reset.hidden = !(topic.value || journal.value || recommended.checked || issueSearch.value);
      empty.hidden = visible !== 0;
      count.textContent = '显示 ' + visible + ' / ' + cards.length + ' 篇';
      if (moveToResults && results.getBoundingClientRect().top < issueAppbar.offsetHeight) {
        results.scrollIntoView({ block: 'start' });
      }
    }

    filters.addEventListener('change', function () { update(true); });
    list.addEventListener('click', function (event) {
      var tag = event.target.closest('.paper-tag');
      if (!tag) return;
      var filter = tag.dataset.filter;
      var active = tagIsActive(tag);
      if (filter === 'recommended') recommended.checked = !active;
      else filterSelects[filter].value = active ? '' : tag.dataset.value;

      var moveFocus = results.getBoundingClientRect().top < issueAppbar.offsetHeight;
      update(true);
      if (moveFocus) count.focus({ preventScroll: true });
    });
    reset.addEventListener('click', function () {
      topic.value = '';
      journal.value = '';
      recommended.checked = false;
      issueSearch.value = '';
      update(true);
      topic.focus({ preventScroll: true });
    });

    view.replaceChildren(head, el('div', { class: 'reader-layout' }, [filters, results]));
    issueController = update;
    issueSearch.disabled = false;
    update(false);
    if (target) {
      target.classList.add('paper--target');
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    } else {
      heading.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }

  function renderIssue(routeInfo, isCurrent) {
    issueAppbar.hidden = false;
    document.title = '东西情报 · ECLab News';
    setAccent();
    loadIssue(routeInfo.label).then(function (issue) {
      if (!isCurrent()) return;
      setAccent(issue.data.accent_color);
      document.title = val(issue.data, 'title', routeInfo.label) + ' · ECLab News';
      renderIssueList(issue, routeInfo.articleKey);
    }).catch(function () {
      if (!isCurrent()) return;
      view.replaceChildren(statusMessage('暂时无法加载本期文献。', false, function () { route(); }));
    });
  }

  issueSearch.addEventListener('input', function (event) {
    if (!event.isComposing && issueController) issueController(true);
  });
  issueSearch.addEventListener('compositionend', function () {
    if (issueController) issueController(true);
  });
  searchClear.addEventListener('click', function () {
    issueSearch.value = '';
    if (issueController) issueController(true);
    issueSearch.focus();
  });

  // ── Routing ──

  function setAccent(color) {
    document.documentElement.style.setProperty('--accent', color || DEFAULT_ACCENT);
  }

  function parseHash() {
    var hash = window.location.hash.replace(/^#\/?/, '');
    var separator = hash.indexOf('?');
    var path = separator < 0 ? hash : hash.slice(0, separator);
    var parts = path.split('/');
    if (parts[0] === 'issue' && parts[1]) {
      try {
        var params = new URLSearchParams(separator < 0 ? '' : hash.slice(separator + 1));
        return { label: decodeURIComponent(parts[1]), articleKey: params.get('article') };
      } catch (_) {}
    }
    return {};
  }

  function route() {
    var revision = ++routeRevision;
    var hash = window.location.hash;
    var routeInfo = parseHash();
    if (routeInfo.label && !archiveTools.hidden) archiveScroll = window.scrollY;
    window.clearTimeout(searchTimer);
    issueController = null;
    issueSearch.value = '';
    issueSearch.disabled = true;
    searchClear.hidden = true;
    archiveTools.hidden = true;
    issueAppbar.hidden = true;
    document.body.classList.toggle('issue-view', Boolean(routeInfo.label));
    view.replaceChildren(statusMessage('加载中…', true));
    window.scrollTo(0, 0);

    function isCurrent() { return routeRevision === revision && window.location.hash === hash; }
    if (routeInfo.label) renderIssue(routeInfo, isCurrent);
    else renderHome(isCurrent);
  }

  function navigate() {
    if (reduceMotion || !document.startViewTransition) { route(); return; }
    document.startViewTransition(route);
  }

  var progressBar = document.getElementById('progress-bar');
  function updateProgress() {
    var maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    progressBar.style.width = (maxScroll > 0 ? Math.min(1, window.scrollY / maxScroll) * 100 : 0) + '%';
  }
  window.addEventListener('scroll', updateProgress, { passive: true });
  window.addEventListener('resize', updateProgress);

  // ── theme (dark / light) ──────────────────────────────────────────────────

  var html = document.documentElement;
  var themeBtns = document.querySelectorAll('.theme-toggle');

  function applyTheme(theme) {
    html.setAttribute('data-theme', theme);
    var label = theme === 'dark' ? '切换浅色模式' : '切换深色模式';
    themeBtns.forEach(function (b) { b.setAttribute('aria-label', label); });
  }

  // The head script has already resolved storage and the system preference.
  applyTheme(html.getAttribute('data-theme') || 'light');

  themeBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try { localStorage.setItem('theme', next); } catch (_) {}
      btn.classList.remove('spinning');
      void btn.offsetWidth;
      btn.classList.add('spinning');
    });
    btn.addEventListener('animationend', function () {
      btn.classList.remove('spinning');
    });
  });

  // ── M3 Expressive scroll-reveal (IntersectionObserver) ──
  function initReveal() {
    if (reduceMotion) {
      document.querySelectorAll('.reveal:not(.revealed)').forEach(function (el) {
        el.classList.add('revealed');
      });
      return;
    }
    var revealEls = document.querySelectorAll('.reveal:not(.revealed)');
    if (!revealEls.length) return;
    if (!('IntersectionObserver' in window)) {
      revealEls.forEach(function (el) { el.classList.add('revealed'); });
      return;
    }
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('revealed');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.1, rootMargin: '0px 0px -30px 0px' });
    revealEls.forEach(function (el) { observer.observe(el); });
  }

  // Run reveal on initial load and after each route change
  initReveal();
  var origRoute = route;
  route = function () {
    origRoute();
    requestAnimationFrame(initReveal);
  };

  // ── M3 Expressive back-to-top FAB ──
  (function initBackToTop() {
    var fab = document.getElementById('back-to-top');
    if (!fab) return;

    var SHOW_THRESHOLD = 300;
    var shown = false;

    function setVisible(visible) {
      if (visible === shown) return;
      shown = visible;
      if (visible) {
        fab.hidden = false;
        fab.classList.remove('fab-exit');
        if (!reduceMotion) fab.classList.add('fab-enter');
      } else {
        fab.classList.remove('fab-enter');
        if (reduceMotion) { fab.hidden = true; }
        else { fab.classList.add('fab-exit'); }
      }
    }

    fab.addEventListener('animationend', function (e) {
      if (e.animationName === 'fab-spring-out') {
        fab.hidden = true;
        fab.classList.remove('fab-exit');
      }
    });

    fab.addEventListener('click', function () {
      var behavior = reduceMotion ? 'auto' : 'smooth';
      window.scrollTo({ top: 0, behavior: behavior });
    });

    function check() { setVisible(window.scrollY > SHOW_THRESHOLD); }

    var ticking = false;
    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () { check(); ticking = false; });
    }
    window.addEventListener('scroll', onScroll, { passive: true });

    // Re-check after route changes (scroll position resets)
    var origRoute2 = route;
    route = function () {
      origRoute2();
      requestAnimationFrame(function () { setVisible(false); check(); });
    };

    // Initial check
    check();
  })();

  // ── Boot ──

  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

  window.addEventListener('hashchange', navigate);
  route();
})();
