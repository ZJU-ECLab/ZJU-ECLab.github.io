/* Emotion & Culture Lab — shared site interactions
 * Theme toggle (persisted), mobile nav drawer, scroll progress bar,
 * dropdown navigation, lightboxes, carousels and back to top.
 * Vanilla JS, no dependencies. */
(function () {
  'use strict';

  // Legacy journal links: the journal used to live at the site root with hash
  // routes like #/ or #/issue/<label>. It now lives at /journal/. If we land on
  // the lab home with such a hash, forward to the journal preserving the route.
  if (window.location.pathname === '/' || window.location.pathname === '/index.html') {
    var h = window.location.hash;
    if (h && /^#\/?(issue\/|$)/.test(h.replace(/^#/, '#'))) {
      if (h === '#/' || h === '#' || /^#\/issue\//.test(h)) {
        window.location.replace('/journal/' + h);
        return;
      }
    }
  }

  var html = document.documentElement;

  // ── theme ──
  function preferredTheme() {
    try {
      var stored = localStorage.getItem('theme');
      if (stored === 'dark' || stored === 'light') return stored;
    } catch (_) {}
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
    return 'light';
  }

  function applyTheme(theme) {
    html.setAttribute('data-theme', theme);
    var btn = document.getElementById('theme-toggle');
    if (btn) {
      btn.setAttribute('aria-label', theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    }
  }

  applyTheme(preferredTheme());

  var themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try { localStorage.setItem('theme', next); } catch (_) {}
      // M3 Expressive spinning animation (matches journal)
      themeBtn.classList.remove('spinning');
      void themeBtn.offsetWidth;
      themeBtn.classList.add('spinning');
    });
    themeBtn.addEventListener('animationend', function () {
      themeBtn.classList.remove('spinning');
    });
  }

  // ── mobile drawer ──
  var navToggle = document.getElementById('nav-toggle');
  var drawer = document.getElementById('mobile-drawer');
  var scrim = document.getElementById('drawer-scrim');

  var drawerClose = drawer && drawer.querySelector('.drawer-close');

  function setDrawer(open) {
    if (!drawer || drawer.classList.contains('open') === open) return;
    drawer.inert = !open;
    document.querySelectorAll('.site-appbar, main, .site-footer, #back-to-top').forEach(function (el) {
      el.inert = open;
    });
    drawer.classList.toggle('open', open);
    if (scrim) scrim.classList.toggle('open', open);
    drawer.setAttribute('aria-hidden', open ? 'false' : 'true');
    navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    (open ? drawerClose : navToggle).focus({ preventScroll: true });
  }

  if (navToggle) navToggle.addEventListener('click', function () {
    setDrawer(!drawer.classList.contains('open'));
  });
  if (drawerClose) drawerClose.addEventListener('click', function () { setDrawer(false); });
  window.addEventListener('resize', function () {
    if (navToggle && !navToggle.offsetWidth) setDrawer(false);
  });
  if (scrim) scrim.addEventListener('click', function () { setDrawer(false); });
  if (drawer) drawer.addEventListener('click', function (e) {
    if (e.target.closest('a')) setDrawer(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') setDrawer(false);
  });

  // ── scroll progress ──
  var pb = document.getElementById('progress-bar');
  if (pb) {
    var update = function () {
      var h = document.documentElement.scrollHeight - window.innerHeight;
      pb.style.width = (h > 0 ? (window.scrollY / h) * 100 : 0) + '%';
    };
    window.addEventListener('scroll', update, { passive: true });
    update();
  }

  // ── appbar scroll state ──
  var appbar = document.getElementById('site-appbar');
  if (appbar) {
    appbar.classList.toggle('scrolled', window.scrollY > 20);
    var appbarTick = false;
    window.addEventListener('scroll', function () {
      if (!appbarTick) {
        requestAnimationFrame(function () {
          appbar.classList.toggle('scrolled', window.scrollY > 20);
          appbarTick = false;
        });
        appbarTick = true;
      }
    }, { passive: true });
  }

  // ── button ripple position tracking ──
  document.querySelectorAll('.btn').forEach(function (btn) {
    btn.addEventListener('pointerdown', function (e) {
      var rect = btn.getBoundingClientRect();
      var x = ((e.clientX - rect.left) / rect.width * 100);
      var y = ((e.clientY - rect.top) / rect.height * 100);
      btn.style.setProperty('--ripple-x', x + '%');
      btn.style.setProperty('--ripple-y', y + '%');
    });
  });

  // ── shared image lightbox (QR code, alumni photos, news images) ──
  (function initImageLightbox() {
    var box = document.getElementById('img-lightbox');
    if (!box) return;
    var fig = box.querySelector('.img-lightbox-fig');
    var bigImg = fig.querySelector('img');
    var cap = fig.querySelector('figcaption');
    var closeBtn = box.querySelector('.img-lightbox-close');
    var lastFocus = null;

    function open(src, caption, alt) {
      lastFocus = document.activeElement;
      bigImg.src = src;
      bigImg.alt = alt || caption || '';
      if (caption) { cap.textContent = caption; cap.hidden = false; }
      else { cap.textContent = ''; cap.hidden = true; }
      box.classList.add('open');
      box.setAttribute('aria-hidden', 'false');
      if (closeBtn) closeBtn.focus({ preventScroll: true });
    }
    function close() {
      if (lastFocus) lastFocus.focus({ preventScroll: true });
      box.classList.remove('open');
      box.setAttribute('aria-hidden', 'true');
      bigImg.removeAttribute('src');
    }

    // Event delegation: any element with [data-zoomable] opens the lightbox.
    document.addEventListener('click', function (e) {
      var trigger = e.target.closest('[data-zoomable]');
      if (!trigger) return;
      e.preventDefault();
      var src = trigger.getAttribute('data-zoomable');
      // If src is empty, fall back to a contained <img>.
      if (!src) {
        var inner = trigger.tagName === 'IMG' ? trigger : trigger.querySelector('img');
        if (inner) src = inner.currentSrc || inner.src;
      }
      if (!src) return;
      open(src, trigger.getAttribute('data-caption'), trigger.getAttribute('alt'));
    });

    if (closeBtn) closeBtn.addEventListener('click', close);
    box.addEventListener('click', function (e) {
      if (e.target === box || e.target === fig) close();  // backdrop dismiss
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && box.classList.contains('open')) close();
    });

    // Tag inline content images (e.g. Markdown images in a news post body) so
    // they're zoomable too, without needing template changes.
    Array.prototype.forEach.call(
      document.querySelectorAll('.news-post-body img, .page-prose img'),
      function (img) {
        if (!img.hasAttribute('data-zoomable')) {
          img.setAttribute('data-zoomable', img.getAttribute('src') || '');
          img.classList.add('zoomable');
        }
      }
    );
  })();

  // ── M3 carousel (alumni past members) ──
  (function initCarousels() {
    var carousels = document.querySelectorAll('[data-carousel]');
    Array.prototype.forEach.call(carousels, function (root) {
      var track = root.querySelector('[data-carousel-track]');
      var prev = root.querySelector('[data-carousel-prev]');
      var next = root.querySelector('[data-carousel-next]');
      if (!track) return;

      function step() {
        // scroll by roughly one item width
        var item = track.querySelector('.carousel-item');
        return item ? item.getBoundingClientRect().width + 16 : track.clientWidth * 0.8;
      }
      function update() {
        var maxScroll = track.scrollWidth - track.clientWidth - 1;
        if (prev) prev.disabled = track.scrollLeft <= 0;
        if (next) next.disabled = track.scrollLeft >= maxScroll;
        // hide both buttons entirely if nothing overflows
        var overflows = track.scrollWidth > track.clientWidth + 2;
        if (prev) prev.hidden = !overflows;
        if (next) next.hidden = !overflows;
      }
      if (prev) prev.addEventListener('click', function () { track.scrollLeft -= step(); });
      if (next) next.addEventListener('click', function () { track.scrollLeft += step(); });
      track.addEventListener('scroll', function () {
        requestAnimationFrame(update);
      }, { passive: true });
      window.addEventListener('resize', function () { requestAnimationFrame(update); });
      // run after images may have changed layout
      update();
      window.addEventListener('load', update);
    });
  })();

  // ── M3 Expressive back-to-top FAB ──
  (function initBackToTop() {
    var fab = document.getElementById('back-to-top');
    if (!fab) return;

    var SHOW_THRESHOLD = 300; // px scrolled before showing
    var shown = false;
    var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function setVisible(visible) {
      if (visible === shown) return;
      shown = visible;
      if (visible) {
        fab.hidden = false;
        fab.classList.remove('fab-exit');
        if (!reduceMotion) {
          fab.classList.add('fab-enter');
        }
      } else {
        fab.classList.remove('fab-enter');
        if (reduceMotion) {
          fab.hidden = true;
        } else {
          fab.classList.add('fab-exit');
        }
      }
    }

    fab.addEventListener('animationend', function (e) {
      if (e.animationName === 'fab-spring-out') {
        fab.hidden = true;
        fab.classList.remove('fab-exit');
      }
    });

    fab.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    });

    var ticking = false;
    window.addEventListener('scroll', function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        setVisible(window.scrollY > SHOW_THRESHOLD);
        ticking = false;
      });
    }, { passive: true });

    // Initial check in case page loads scrolled (e.g. browser restore)
    if (window.scrollY > SHOW_THRESHOLD) setVisible(true);
  })();

  // ── dropdown menu positioning ──
  (function initDropdownPortals() {
    var navItems = document.querySelectorAll('.nav-item.has-children');
    if (!navItems.length) return;
    
    var openSubmenu = null;
    var openNavItem = null;
    var returningFocus = false;
    var closeTimer = null;
    
    function positionSubmenu(navItem, submenu) {
      var navLink = navItem.querySelector('.nav-link');
      if (!navLink) return;
      
      var linkRect = navLink.getBoundingClientRect();
      
      // Get submenu width without it being visible (to avoid layout shift)
      var wasOpen = submenu.classList.contains('open');
      if (!wasOpen) {
        // Temporarily make it visible off-screen to measure
        submenu.style.visibility = 'hidden';
        submenu.style.opacity = '1';
        submenu.style.display = 'flex';
      }
      var submenuWidth = submenu.offsetWidth;
      if (!wasOpen) {
        submenu.style.visibility = '';
        submenu.style.opacity = '';
        submenu.style.display = '';
      }
      
      // Position below the nav link, centered horizontally
      var left = linkRect.left + (linkRect.width / 2) - (submenuWidth / 2);
      var top = linkRect.bottom + 4;
      
      // Keep within viewport bounds
      var rightEdge = left + submenuWidth;
      if (rightEdge > window.innerWidth - 14) {
        left = window.innerWidth - submenuWidth - 14;
      }
      if (left < 14) left = 14;
      
      submenu.style.left = left + 'px';
      submenu.style.top = top + 'px';
    }
    
    function showSubmenu(navItem, submenu) {
      // Close any other open submenu
      if (openSubmenu && openSubmenu !== submenu) {
        hideSubmenu(openNavItem, openSubmenu, true);
      }
      
      clearTimeout(closeTimer);
      // Position once when opening, not on every hover
      if (!submenu.classList.contains('open')) {
        positionSubmenu(navItem, submenu);
      }
      submenu.classList.add('open');
      navItem.classList.add('submenu-open');
      navItem.querySelector('.nav-link').setAttribute('aria-expanded', 'true');
      openSubmenu = submenu;
      openNavItem = navItem;
    }
    
    function hideSubmenu(navItem, submenu, immediate) {
      clearTimeout(closeTimer);
      function close() {
        submenu.classList.remove('open');
        navItem.classList.remove('submenu-open');
        navItem.querySelector('.nav-link').setAttribute('aria-expanded', 'false');
        if (openSubmenu === submenu) {
          openSubmenu = null;
          openNavItem = null;
        }
      }
      if (immediate) {
        close();
      } else {
        // Delay to allow moving from link to submenu
        closeTimer = setTimeout(close, 150);
      }
    }
    
    navItems.forEach(function(navItem) {
      var submenu = navItem.querySelector('.nav-submenu');
      var navLink = navItem.querySelector('.nav-link');
      if (!submenu || !navLink) return;
      
      // Position submenus independently of the fixed header.
      document.body.appendChild(submenu);
      
      // Show on hover
      navLink.addEventListener('mouseenter', function() {
        showSubmenu(navItem, submenu);
      });
      
      // Hide when leaving link (with delay)
      navLink.addEventListener('mouseleave', function() {
        hideSubmenu(navItem, submenu, false);
      });
      
      // Keep open when hovering submenu
      submenu.addEventListener('mouseenter', function() {
        clearTimeout(closeTimer);
      });
      
      // Hide when leaving submenu
      submenu.addEventListener('mouseleave', function() {
        hideSubmenu(navItem, submenu, false);
      });
      
      // Show on focus (keyboard navigation)
      navLink.addEventListener('focus', function() {
        if (!returningFocus) showSubmenu(navItem, submenu);
      });

      navLink.addEventListener('keydown', function(e) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          showSubmenu(navItem, submenu);
          submenu.querySelector('a').focus();
        }
      });
      
      // Keep open when focusing items in submenu
      submenu.addEventListener('focusin', function() {
        clearTimeout(closeTimer);
        showSubmenu(navItem, submenu);
      });
      
      // Hide when focus leaves both link and submenu
      submenu.addEventListener('focusout', function(e) {
        // Check if focus is moving outside both navLink and submenu
        setTimeout(function() {
          if (!navLink.matches(':focus') && !submenu.contains(document.activeElement)) {
            hideSubmenu(navItem, submenu, true);
          }
        }, 0);
      });
      
      navLink.addEventListener('blur', function() {
        // Check if focus is moving to submenu
        setTimeout(function() {
          if (!submenu.contains(document.activeElement)) {
            hideSubmenu(navItem, submenu, true);
          }
        }, 0);
      });
      
      // Reposition on scroll/resize
      var repositionHandler = function() {
        if (submenu.classList.contains('open')) {
          if (navLink.offsetWidth) positionSubmenu(navItem, submenu);
          else hideSubmenu(navItem, submenu, true);
        }
      };
      window.addEventListener('scroll', repositionHandler, { passive: true });
      window.addEventListener('resize', repositionHandler);
    });
    
    // Close on Escape key
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && openSubmenu) {
        e.preventDefault();
        var trigger = openNavItem.querySelector('.nav-link');
        hideSubmenu(openNavItem, openSubmenu, true);
        returningFocus = true;
        trigger.focus();
        returningFocus = false;
      }
    });
    
    // Close when clicking outside
    document.addEventListener('click', function(e) {
      if (!openSubmenu) return;
      var clickedNavItem = e.target.closest('.nav-item.has-children');
      var clickedSubmenu = e.target.closest('.nav-submenu');
      if (!clickedNavItem && !clickedSubmenu) {
        hideSubmenu(openNavItem, openSubmenu, true);
      }
    });
  })();

  // ── News carousel (matches alumni carousel) ──
  (function initNewsCarousels() {
    var carousels = document.querySelectorAll('.news-carousel');
    Array.prototype.forEach.call(carousels, function (root) {
      var track = root.querySelector('.news-carousel-track');
      var prev = root.querySelector('.news-carousel-btn.prev');
      var next = root.querySelector('.news-carousel-btn.next');
      if (!track) return;

      function step() {
        // scroll by roughly one item width
        var item = track.querySelector('.news-carousel-slide');
        return item ? item.getBoundingClientRect().width + 16 : track.clientWidth * 0.8;
      }
      function update() {
        var maxScroll = track.scrollWidth - track.clientWidth - 1;
        if (prev) prev.disabled = track.scrollLeft <= 0;
        if (next) next.disabled = track.scrollLeft >= maxScroll;
        // hide both buttons entirely if nothing overflows
        var overflows = track.scrollWidth > track.clientWidth + 2;
        if (prev) prev.hidden = !overflows;
        if (next) next.hidden = !overflows;
      }
      if (prev) prev.addEventListener('click', function () { track.scrollLeft -= step(); });
      if (next) next.addEventListener('click', function () { track.scrollLeft += step(); });
      track.addEventListener('scroll', function () {
        requestAnimationFrame(update);
      }, { passive: true });
      window.addEventListener('resize', function () { requestAnimationFrame(update); });
      // run after images may have changed layout
      update();
      window.addEventListener('load', update);
    });
  })();
})();
