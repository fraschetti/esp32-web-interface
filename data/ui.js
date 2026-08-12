/*
 * This file is part of the esp8266 web interface
 *
 * Copyright (C) 2018 Johannes Huebner <dev@johanneshuebner.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

// CACHE_VERSION is already a global by the time this runs -- assetloader.js
// (loaded first, see index.html) declares it at top level before resolving
// every data-src/data-href element, ui.js's own tag included. Reused below
// to cache-bust chart.min.js, which is loaded dynamically rather than via a
// static <script> tag and so can't carry its own baked-in query string. This
// used to read it back off ui.js's own <script src> (via
// document.currentScript) instead of relying on a global -- redundant now
// that assetloader.js already establishes one before any of these scripts
// run.

var ui = {

    // The API endpoint to query to get firmware release available in Github
	githubFirmwareReleaseURL: 'https://api.github.com/repos/jsphuebner/stm32-sine/releases',

  //Handle for auto refresh interval
  autoRefreshHandle: 0,
  refreshTimer: 0,
  refreshIntervalMs: 2000,
  autoRefreshEnabled: false,
  refreshInFlight: false,
  editMode: false,
  editModeTimer: 0,

	// temp variable to store updates from Parameter Database
	paramUpdates: "",

	// Status of visibility of parameter categories. E.g. Motor, Inverter. true = visible, false = not visible.
	categoryVisible: {},

	// Keep a stable set of DOM rows so auto-refresh updates the table in place instead of tearing it down every time.
	tableState: {
		paramRows: {},
		spotRows: {},
		favoriteSpotRows: {},
		categoryRows: {},
		initialized: false,
		statusInitialized: false,
		statusCells: {}
	},

	// Track whether parameter edits have been made locally but not yet flashed to the inverter.
	unsavedParamChanges: false,
	parameterWriteQueue: [],
	parameterWriteInFlight: false,
	canMappingTabInitialized: false,
	filesTabInitialized: false,
	wifiTabInitialized: false,
	activeTabName: 'dashboard',
	favoriteSpotValuesCookieName: 'esp32-favorites',
	favoritesLiveActive: false,
	favoritesLiveMaxCount: 9,
	// Matches the navbar's actual starting width (180px, see #navbar in style.css)
	// -- toggleNavbar() happened to work before this was set explicitly too, since
	// undefined is falsy and takes the same branch as false, but that relied on
	// coincidence rather than saying what's actually true on page load.
	navbarIsBig: true,

	shrinkNavbar: function() {
		document.getElementById("navbar").style.width = "80px";
		var cw = document.getElementById("content-wrapper");
		cw.style.left = "80px";
		cw.style.width = "calc(100% - 80px)";
		var logo = document.getElementById("logo");
		logo.style.width = "80px";
		logo.style.height = "50px";
		// hide toggles, version box
		var itemsToHideOnSmallScreen = document.getElementsByClassName("small-screen-hide");
		for ( let i = 0; i < itemsToHideOnSmallScreen.length; i++ ) {
			itemsToHideOnSmallScreen[i].hidden = true;
		}
	},

	growNavbar: function() {
		document.getElementById("navbar").style.width = "180px";
		var cw = document.getElementById("content-wrapper");
		cw.style.left = "180px";
		cw.style.width = "calc(100% - 180px)";
		var logo = document.getElementById("logo");
		logo.style.width = "180px";
		logo.style.height = "100px";
		// show toggles, version box
		var itemsToShowOnBigScreen = document.getElementsByClassName("small-screen-hide");
		for ( let i = 0; i < itemsToShowOnBigScreen.length; i++ ) {
			itemsToShowOnBigScreen[i].hidden = false;
		}
	},
	
	toggleNavbar: function() {
		if ( ui.navbarIsBig ) {
			ui.shrinkNavbar();
			ui.navbarIsBig = false;
		} else {
			ui.growNavbar();
			ui.navbarIsBig = true;
		}
	},

	/** @brief inject a <script> tag once, deferring the (often large) file load until it's actually needed */
	loadScriptOnce: function(src, callback)
	{
		var versionedSrc = src + (CACHE_VERSION ? ('?v=' + CACHE_VERSION) : '');
		var existing = document.querySelector('script[src="' + versionedSrc + '"]');
		if (existing) {
			if (existing.dataset.loaded) callback();
			else existing.addEventListener('load', callback);
			return;
		}

		var script = document.createElement('script');
		script.src = versionedSrc;
		script.onload = function() {
			script.dataset.loaded = 'true';
			callback();
		};
		document.head.appendChild(script);
	},

	initLazyTabContent: function(pageName)
	{
		if (pageName == "plot" && !plot.chartInitialized) {
			plot.chartInitialized = true;
			ui.loadScriptOnce('chart.min.js', function() {
				plot.generateChart();
			});
		}

		if (pageName == "canmapping" && !ui.canMappingTabInitialized) {
			ui.canMappingTabInitialized = true;
			setTimeout(function() {
				ui.populateSpotValueDropDown();
				ui.populateExistingCanMappingTable();
			}, 0);
		}

		if (pageName == "files" && !ui.filesTabInitialized) {
			ui.filesTabInitialized = true;
			setTimeout(function() {
				ui.populateFileList();
			}, 0);
		}

		if (pageName == "wifi" && !ui.wifiTabInitialized) {
			ui.wifiTabInitialized = true;
			setTimeout(function() {
				wifi.populateWiFiTab();
			}, 0);
		}
	},

	getFavoriteSpotValues: function()
	{
		var favorites = [];
		var cookie = document.cookie.split(';').map(function(item) { return item.trim(); }).find(function(item) {
			return item.indexOf(ui.favoriteSpotValuesCookieName + '=') === 0;
		});
		if (!cookie) return favorites;

		try {
			favorites = JSON.parse(decodeURIComponent(cookie.substring(ui.favoriteSpotValuesCookieName.length + 1)));
			if (!Array.isArray(favorites)) favorites = [];
		} catch (e) {
			favorites = [];
		}

		var normalized = [];
		for (var i = 0; i < favorites.length; i++) {
			var name = favorites[i];
			if (typeof name === 'string' && name.length && normalized.indexOf(name) === -1) {
				normalized.push(name);
			}
		}
		return normalized;
	},

	saveFavoriteSpotValues: function(favorites)
	{
		var normalized = [];
		for (var i = 0; i < favorites.length; i++) {
			var name = favorites[i];
			if (typeof name === 'string' && name.length && normalized.indexOf(name) === -1) {
				normalized.push(name);
			}
		}

		var expires = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString();
		document.cookie = ui.favoriteSpotValuesCookieName + '=' + encodeURIComponent(JSON.stringify(normalized)) + '; expires=' + expires + '; path=/';
	},

	isFavoriteSpotValue: function(name)
	{
		return ui.getFavoriteSpotValues().indexOf(name) !== -1;
	},

	toggleFavoriteSpotValue: function(name)
	{
		var favorites = ui.getFavoriteSpotValues();
		var index = favorites.indexOf(name);
		if (index === -1) {
			favorites.push(name);
		} else {
			favorites.splice(index, 1);
		}
		ui.saveFavoriteSpotValues(favorites);
		if (ui.activeTabName === 'spotvalues') {
			// Re-render from already-cached data instantly instead of calling
			// updateTables(), which would wait on a full network round-trip just to
			// flip one star -- noticeably laggy for something that should be instant.
			var cachedValues = paramsCache.getData();
			if (cachedValues) ui.renderTables(cachedValues);
		}
	},

	/** @brief enable/disable the real-time-favorites checkbox based on the current
	 * favorite count -- it uses the same "stream" command as live plotting, which
	 * only stays fast up to inverter.getValues()'s 10-item cap (see PROTOCOL.md /
	 * inverter.js). Capped at 9 here, not 10: "uptime" always rides along as an
	 * extra item (see acquireFavoritesLive()) so the navbar's uptime footer stays
	 * fresh while this mode has the normal 2s poll paused, which otherwise would
	 * be the only thing keeping it updated. */
	refreshFavoritesLiveAvailability: function(count)
	{
		var label = document.getElementById('favorites-live-label');
		if (!label) return;

		if (ui.favoritesLiveActive) return; // don't yank the control out from under an active session

		// Deliberately not disabling the checkbox here (see toggleFavoritesLive()) --
		// a disabled control can't be tapped at all on a touchscreen, so there'd be
		// no way to discover *why* short of a hover tooltip, which touch has no
		// equivalent of. Left clickable; the tooltip is just the hover-friendly
		// version of the same explanation toggleFavoritesLive() gives everyone else.
		var available = count > 0 && count <= ui.favoritesLiveMaxCount;
		label.title = available
			? 'Real-time updates (up to ' + ui.favoritesLiveMaxCount + ' favorites)'
			: 'Real-time updates (needs 1-' + ui.favoritesLiveMaxCount + ' favorites, you have ' + count + ')';
	},

	/** @brief toggle real-time (stream-based) refresh for just the favorited spot
	 * values. Much faster than the normal 2s poll, but only safe for a handful of
	 * items -- see refreshFavoritesLiveAvailability(). While active, the main spot
	 * values table is hidden (so nothing needs adding a favorite mid-session --
	 * its stars are the only way to add one, and they're not reachable) and the
	 * page's normal auto-refresh is paused. openPage() calls this with false when
	 * navigating away from the spotvalues tab, and does the equivalent for
	 * plot.js's own rapid-poll mode -- since leaving a tab always stops that
	 * tab's fast loop, the two can never be active at the same time, so neither
	 * mode needs to know the other exists. */
	toggleFavoritesLive: function(enabled)
	{
		var favoriteNames = ui.getFavoriteSpotValues();
		if (enabled && favoriteNames.length === 0)
		{
			document.getElementById('favorites-live-checkbox').checked = false;
			alert('No favorites yet. Star some spot values first, then real-time updates can show just those.');
			return;
		}
		if (enabled && favoriteNames.length > ui.favoritesLiveMaxCount)
		{
			document.getElementById('favorites-live-checkbox').checked = false;
			alert('Real-time updates only support up to ' + ui.favoritesLiveMaxCount + ' favorites -- you have ' +
				favoriteNames.length + '. Remove some favorites to enable this.');
			return;
		}

		ui.favoritesLiveActive = enabled;
		document.getElementById('favorites-live-checkbox').checked = enabled;
		document.getElementById('spot-values-section').style.display = enabled ? 'none' : '';

		if (enabled)
		{
			ui.pauseAutoReload();
			ui.setAutoReloadControlVisible(false);
			ui.acquireFavoritesLive();
		}
		else
		{
			ui.resumeAutoReload();
			ui.setAutoReloadControlVisible(true);
		}
	},

	/** @brief drives real-time favorites mode: request the latest value for every
	 * favorite (one repetition each, via the same stream/get path plot.js uses),
	 * write it straight into the favorites table, then immediately loop -- no
	 * fixed interval, same pattern as plot.acquire(). */
	acquireFavoritesLive: function()
	{
		if (!ui.favoritesLiveActive) return;

		var favoriteNames = ui.getFavoriteSpotValues();
		if (!favoriteNames.length)
		{
			// Last favorite got removed (from the still-visible favorites table's own
			// star) while this was running -- nothing left to show, so stop cleanly.
			document.getElementById('favorites-live-checkbox').checked = false;
			ui.toggleFavoritesLive(false);
			return;
		}

		// Always also fetch uptime, whether or not it's one of the user's actual
		// favorites -- the navbar's uptime footer is normally kept fresh by the 2s
		// poll (populateUptime(), called from renderTables()), which this mode
		// pauses. Riding along on the same stream request is free; a separate
		// tick just for uptime isn't worth the added complexity/traffic.
		//
		// Only added if paramsCache already confirms "uptime" actually exists on the
		// connected device -- see the matching comment in plot.js's acquire() for why
		// requesting a name the firmware doesn't recognize is worse than just missing
		// that one value (it desyncs every item requested after it in the reply).
		var items = favoriteNames.slice();
		if (paramsCache.data && paramsCache.data.uptime && items.indexOf('uptime') === -1) items.push('uptime');

		inverter.getValues(items, 1, function(values)
		{
			if (!ui.favoritesLiveActive) return; // stopped while this request was in flight

			for (var name in values)
			{
				var row = ui.tableState.favoriteSpotRows[name];
				if (!row) continue;

				var samples = values[name];
				var latest = samples[samples.length - 1];
				// getValues() only ever returns raw numbers -- "get"/"stream" have no
				// way to convey an enum label on the wire -- so resolve it the same
				// way the normal (non-live) table does, through the cached "json"
				// dump's enum definition. Without this, an enum favorite (version,
				// opmode, status, ...) showed its raw numeric key here while the
				// same field elsewhere on the page showed the real label.
				var text = paramsCache.resolveEnumLabel(name, latest);
				if (row._cellContent[1] !== text)
				{
					row.cells[1].innerHTML = text;
					row._cellContent[1] = text;
				}
			}

			ui.updateUptimeFromLiveValue(values.uptime);
			ui.acquireFavoritesLive();
		});
	},

	/** @brief feed a freshly-fetched uptime sample (from a stream/get response,
	 * bypassing the paused 2s poll) into the same cache + formatting path
	 * populateUptime() normally reads from, so the navbar footer keeps updating
	 * during favorites-live/plot modes without duplicating that logic. */
	updateUptimeFromLiveValue: function(uptimeSamples)
	{
		if (!uptimeSamples || !uptimeSamples.length || !paramsCache.data) return;
		if (!paramsCache.data.uptime) paramsCache.data.uptime = {};
		paramsCache.data.uptime.value = uptimeSamples[uptimeSamples.length - 1];
		ui.populateUptime();
	},

	/** @brief switch to a different page tab */
	openPage: function(pageName, elmnt, color)
	{
		var i, tabdiv, tablinks;
		var previousTabName = ui.activeTabName;

		// Leaving a tab stops that tab's own rapid-poll mode, if it has one and
		// it's currently running -- otherwise it'd keep polling the inverter in
		// the background indefinitely with nothing left on screen to show for it,
		// and it's what keeps plot mode and favorites-live mutually exclusive
		// without either needing to check the other's state (see their own
		// comments): you can't reach one's "start" control without having already
		// left, and thus stopped, the other.
		if (previousTabName === 'plot' && pageName !== 'plot' && typeof plot !== 'undefined' && !plot.stop) {
			plot.stopPlot();
		}
		if (previousTabName === 'spotvalues' && pageName !== 'spotvalues' && ui.favoritesLiveActive) {
			ui.toggleFavoritesLive(false);
		}

		tabdiv = document.getElementsByClassName("tabdiv");
		for (i = 0; i < tabdiv.length; i++) {
			tabdiv[i].classList.remove("is-active");
		}

		tablinks = document.getElementsByClassName("tablink");
		for (i = 0; i < tablinks.length; i++) {
			tablinks[i].classList.remove("is-active");
			tablinks[i].style.backgroundColor = "";
		}

		var selectedTab = document.getElementById(pageName);
		if (selectedTab) {
			selectedTab.classList.add("is-active");
		}
		ui.activeTabName = pageName;
		if (elmnt) {
			elmnt.classList.add("is-active");
			elmnt.style.backgroundColor = color;
		}

		if (window.location.hash !== '#' + pageName) {
			window.location.hash = pageName;
		}

		ui.initLazyTabContent(pageName);

		var mainRights = document.getElementsByClassName("main-right");
		if ( pageName == "spotvalues" ) {
			for ( i = 0; i < mainRights.length; i++ ) {
				mainRights[i].style.display = "none";
			}
	    } else {
			for ( i = 0; i < mainRights.length; i++ ) {
				mainRights[i].style.display = "block";
			}
	    }

		// If auto-reload is on, the recurring loop already keeps every tab's data
		// current within one refresh interval regardless of which tab is active --
		// an extra fetch here would just be redundant with whatever tick is already
		// scheduled. It's only when auto-reload is off (manually, or because the
		// tab just left had it paused for plot/favorites-live and that was the
		// user's own prior preference -- see resumeAutoReload()) that nothing else
		// will ever fetch fresh data for the tab just switched to, so this one-off
		// call exists specifically to cover that case.
		if (!ui.autoRefreshEnabled)
		{
			ui.refresh();
		}
	},

	/** @brief excutes when page finished loading. Creates tables and chart */
	onLoad: function()
	{
		// Set up listener to execute commands when enter is pressed (dashboard, command box)
		var commandinput = document.getElementById('commandinput');
		commandinput.addEventListener("keyup", function(event)
		{
			if ( event.keyCode == 13 )
			{
	            event.preventDefault();
	            ui.dashboardCommand();
			}
		});

		// Enter/exit edit mode immediately on real focus events, instead of only finding
		// out on the next refresh cycle (or the checkEditModeTimeout() polling fallback,
		// which still runs as a safety net -- e.g. if a table diff replaces a focused
		// field's DOM node without a clean blur firing first).
		var paramsTable = document.getElementById('params');
		paramsTable.addEventListener('focusin', function(event) {
			if (event.target.tagName === 'INPUT' || event.target.tagName === 'SELECT') {
				ui.setEditMode(true);
			}
		});
		paramsTable.addEventListener('focusout', function(event) {
			if (event.target.tagName === 'INPUT' || event.target.tagName === 'SELECT') {
				ui.setEditMode(false);
			}
		});

		setTimeout(function() {
			// Build a name -> tablink lookup from the actual markup instead of constructing
			// a CSS selector out of the URL hash -- a hash containing quote/bracket characters
			// could produce an invalid selector and throw, aborting all the initialization below.
			var tablinks = document.getElementsByClassName('tablink');
			var tabElementByName = {};
			for (var i = 0; i < tablinks.length; i++) {
				var onclick = tablinks[i].getAttribute('onclick');
				var match = onclick && onclick.match(/openPage\('([^']+)'/);
				if (match) {
					tabElementByName[match[1]] = tablinks[i];
				}
			}

			var initialTab = window.location.hash ? window.location.hash.substring(1) : 'dashboard';
			if (!(initialTab in tabElementByName)) {
				initialTab = 'dashboard';
			}

			ui.openPage(initialTab, tabElementByName[initialTab], 'white');
			ui.refresh();
			ui.refreshParamSaveButtonState();
			ui.refreshStatusBox();
			ui.refreshMessagesBox();
			ui.setAutoReload(true);
			setTimeout(function() {
				ui.parameterDatabaseCheckForUpdates();
			}, 250);
		}, 0);
	},

	/** @brief automatically update data on the UI
	 * Runs on every tab, not just the ones that display parameter/spot-value data --
	 * the background query and the "Connecting..."/communication-error banner it drives
	 * are universal, so a tab like Files or WiFi Settings still reports a real comms
	 * problem even though it has nothing on screen that depends on the fetched data. */
	refresh: function()
	{
		if (ui.refreshInFlight || ui.editMode) return;
		ui.refreshInFlight = true;

		var finishRefresh = function()
		{
			ui.refreshStatusBox();
			if (ui.activeTabName === 'dashboard') {
				ui.refreshMessagesBox();
			}
			ui.refreshInFlight = false;
			if (ui.autoRefreshEnabled && !ui.editMode)
			{
				clearTimeout(ui.refreshTimer);
				ui.refreshTimer = setTimeout(ui.refresh, ui.refreshIntervalMs);
			}
		};

		ui.updateTables(finishRefresh);
	},

	/** @brief send arbitrary command to inverter and print result
	 * @param cmd command string to be sent */
	sendCmd: function(cmd)
	{
		inverter.sendCmd(cmd, function(reply)
		{
			document.getElementById("message").innerHTML = reply;
		});
	},

	/** @brief generates parameter and spotvalue tables */
	updateTables: function(replyFunc)
	{
		var tableParam = document.getElementById("params");

		// Don't run if any one of the param boxes are highlighted (i.e. don't clobber what the user is typing)
		var paramFields = tableParam.querySelectorAll('input, select');
		var activeField = null;
		for ( var i = 0; i < paramFields.length; i++ )
		{
			if ( paramFields[i] === document.activeElement )
			{
				activeField = paramFields[i];
				break;
			}
		}
		if (activeField)
		{
			ui.setEditMode(true);
			ui.refreshInFlight = false;
			return;
		}
		ui.setEditMode(false);

		// Same condition _fetchParamList() uses to decide connecting-vs-error: once
		// a failure has already been confirmed (2 strikes) or we've connected
		// before, don't force this back to the neutral "Connecting..."/spinner
		// state at the start of every poll cycle just because a render hasn't
		// happened yet -- that was overwriting an already-correct red error bar
		// with "Connecting..." every ~2s, right before the fetch below flipped it
		// back to red again a moment later. Only show it while genuinely still
		// establishing the very first connection.
		if (!paramsCache.hasConnectedOnce && paramsCache.failedFetchCount < 2)
		{
			document.getElementById("spinner-div").style.visibility = "visible";
			ui.showConnectingBar();
		}

		inverter.getParamList(function(values, succeeded)
		{
			// A failed/dropped poll means `values` is just {} (see getParamList()) --
			// rendering against that would make every row in every table look like it
			// no longer exists, wiping the whole page blank until the next poll
			// succeeds. Leave whatever's already on screen alone instead; the
			// connecting/error bar (driven from inside getParamList itself) is what's
			// supposed to communicate the problem, not an emptied-out table.
			if (!succeeded)
			{
				document.getElementById("spinner-div").style.visibility = "hidden";
				ui.refreshParamSaveButtonState();
				if (replyFunc) replyFunc(values);
				return;
			}

			ui.renderTables(values);
			if (replyFunc) replyFunc(values);
		});
	},

	/** @brief render the parameter/spotvalue/favorites tables from a given values
	 * object -- shared by the periodic poll (updateTables(), fed by a fresh fetch)
	 * and by anything that needs to re-render already-cached data instantly
	 * without waiting on a network round-trip (e.g. toggleFavoriteSpotValue(),
	 * which used to call updateTables() and pay for a full fetch just to flip
	 * one star -- noticeably laggy for something that should be instant). */
	renderTables: function(values)
	{
		var tableParam = document.getElementById("params");
		var tableSpot = document.getElementById("spotValues");
		var tableFavoriteSpot = document.getElementById("favoriteSpotValues");

		// Read the favorites cookie once per refresh instead of once per spot value.
		var favoriteNames = ui.getFavoriteSpotValues();
		var favoriteSet = {};
		for (var i = 0; i < favoriteNames.length; i++) favoriteSet[favoriteNames[i]] = true;
		ui.refreshFavoritesLiveAvailability(favoriteNames.length);

		var params = {};
		var currentParamNames = {};
		var currentSpotNames = {};
		var currentFavoriteSpotNames = {};
		var isInitialRender = !ui.tableState.initialized;

		if (isInitialRender)
		{
			while (tableParam.rows.length > 1) tableParam.deleteRow(1);
			while (tableSpot.rows.length > 1) tableSpot.deleteRow(1);
			while (tableFavoriteSpot.rows.length > 1) tableFavoriteSpot.deleteRow(1);
			ui.tableState.paramRows = {};
			ui.tableState.spotRows = {};
			ui.tableState.favoriteSpotRows = {};
			ui.tableState.categoryRows = {};
			ui.tableState.initialized = true;
		}

		for (var name in values)
		{
			var param = values[name];

			// Get docstring
			var docstring = docstrings.get(name);
			if ( docstring !== "" )
			{
				var nameWithTooltip = "<div class=\"tooltip\">" + name + "<span class=\"tooltiptext\">" + docstring + "</span></div>";
			}
			else
			{
				nameWithTooltip = name;
			}

			if (param.isparam)
			{
				var valInput;
				var unit = param.unit;
				var index = "-";
				params[name] = param.value;

				// Initialise categoryVisible toggles if needed (on first load for example). Make visible by default.
				if ( !(param.category in ui.categoryVisible) )
					ui.categoryVisible[param.category] = true;

				// Create the category's header row the first time any of its params is
				// seen, rather than only during the very first render -- params/categories
				// are cached and reused across refreshes (not torn down and rebuilt each
				// poll like the old code did), so gating this on "initial render only" meant
				// a category whose params didn't happen to be part of that first response
				// (e.g. a hidden category, or one added later) would never get a header at
				// all, leaving its rows looking ungrouped.
				if (!ui.tableState.categoryRows[param.category])
				{
					var icon = ui.categoryVisible[param.category] ? '-' : '+';
					ui.addRow(tableParam, [ '<BUTTON onclick="ui.toggleVisibility(\'' +
						param.category + '\');" style="background: none; border: none; font-weight: bold;">' + icon + ' ' +
						param.category + '</BUTTON>' ], true);
					ui.tableState.categoryRows[param.category] = true;
				}

				if (param.enums)
				{
					// A handful of enums (pinswap, and the read-only canio/status spot
					// values) are combinable bit flags rather than a mutually exclusive
					// choice -- checking param.value against a single enum key (the old
					// approach) got this wrong for any actual combination (e.g. pinswap=3),
					// which fell through to a read-only, uneditable bullet list with no way
					// to change it at all. Detected structurally instead (3+ non-zero keys,
					// all powers of two), so it stays correct regardless of the param's
					// current value.
					if (ui.isBitmaskEnum(param.enums))
					{
						valInput = '<span class="bitmask-group">';
						for (var key in param.enums)
						{
							if (Number(key) === 0) continue; // nothing to toggle for e.g. "0=None"
							var bitHelp = docstrings.getEnumHelp(name, key, param.enums[key]);
							var bitTitle = bitHelp ? ' title="' + ui.escapeAttr(bitHelp) + '"' : '';
							var bitChecked = (param.value & key) ? ' checked' : '';
							valInput += '<label class="bitmask-bit"' + bitTitle + '><input type="checkbox" data-bit="' + key + '"' + bitChecked +
								' onchange="ui.toggleBitmaskParam(\'' + name + '\', ' + key + ', this.checked)"/>' + param.enums[key] + '</label>';
						}
						valInput += '</span>';
					}
					else
					{
					    valInput = '<SELECT onchange="ui.showParamUpdateModal(\'' + name + '\', this.value)">';

					    for (var idx in param.enums)
					    {
					    	var optHelp = docstrings.getEnumHelp(name, idx, param.enums[idx]);
      						valInput += '<OPTION value="' + idx + '"';
						    if (optHelp) valInput += ' title="' + ui.escapeAttr(optHelp) + '"';
						    if (idx == param.value)
							    valInput += " selected";
						    valInput += '>' + param.enums[idx] + '</OPTION>';
					    }
					    valInput += '</SELECT>';
					}
					unit = "";
				}
				else
				{
					valInput = '<INPUT type="number" min="' + param.minimum + '" max="' + param.maximum +
						'" step="' + (Number.isInteger(param.value) ? 1 : 0.04) + '" value="' + param.value + '" onchange="ui.showParamUpdateModal(\'' + name + '\', this.value)"/>';
				}

				if (param.i !== undefined)
				    index = param.i;

				var row = ui.tableState.paramRows[name];
				if (!row)
				{
					row = tableParam.insertRow(-1);
					row._cellContent = [];
					ui.tableState.paramRows[name] = row;
				}
				currentParamNames[name] = true;

				var content = [ index, nameWithTooltip, valInput, unit, param.minimum, param.maximum, param.default ];
				var colSpan = tableParam.rows[0].cells.length - content.length + 1;
				while (row.cells.length > content.length) row.deleteCell(row.cells.length - 1);
				for (var i = 0; i < content.length; i++)
				{
					var cell = row.cells[i];
					if (!cell)
					{
						cell = row.insertCell(-1);
					}
					// Compare against what we last wrote rather than reading innerHTML back,
					// since the browser isn't guaranteed to round-trip the markup byte-for-byte.
					if (row._cellContent[i] !== content[i])
						cell.innerHTML = content[i];
					cell.colSpan = colSpan;
				}
				row._cellContent = content;
				row.style.display = ui.categoryVisible[param.category] ? "" : "none";
			}
			else
			{
				var checkHtml = '<INPUT type="checkbox" data-name="' + name + '" data-axis="left" /> l';
				checkHtml += ' <INPUT type="checkbox" data-name="' + name + '" data-axis="right" /> r';
				var unit = param.unit;
				var display;
				var isFavorite = !!favoriteSet[name];
				var favoriteButton = '<button class="favorite-toggle' + (isFavorite ? ' is-favorite' : '') + '" onclick="ui.toggleFavoriteSpotValue(\'' + name + '\')">' + (isFavorite ? '★' : '☆') + '</button>';

				if (param.enums)
				{
					if (param.enums[param.value])
 						{
 							display = param.enums[param.value];
 						}
					else
					{
						var active = [];
						for (var key in param.enums)
						{
							if (param.value & key)
								active.push(param.enums[key]);
						}
						display = active.join('|');
					}
					unit = "";
				}
				else
				{
					display = param.value;
				}

				var row = ui.tableState.spotRows[name];
				if (!row)
				{
					row = tableSpot.insertRow(-1);
					row._cellContent = [];
					ui.tableState.spotRows[name] = row;
				}
				currentSpotNames[name] = true;

				var content = [ favoriteButton + ' ' + nameWithTooltip, display, unit ];
				var colSpan = tableSpot.rows[0].cells.length - content.length + 1;
				while (row.cells.length > content.length) row.deleteCell(row.cells.length - 1);
				for (var i = 0; i < content.length; i++)
				{
					var cell = row.cells[i];
					if (!cell)
					{
						cell = row.insertCell(-1);
					}
					if (row._cellContent[i] !== content[i])
						cell.innerHTML = content[i];
					cell.colSpan = colSpan;
				}
				row._cellContent = content;
				row.style.display = "";

				// Mirror this row into the favorites table at the top of the page --
				// same content (including the same toggle star, so un-favoriting from
				// either place stays in sync), just a filtered subset.
				if (isFavorite)
				{
					var favRow = ui.tableState.favoriteSpotRows[name];
					if (!favRow)
					{
						favRow = tableFavoriteSpot.insertRow(-1);
						favRow._cellContent = [];
						ui.tableState.favoriteSpotRows[name] = favRow;
					}
					currentFavoriteSpotNames[name] = true;

					var favColSpan = tableFavoriteSpot.rows[0].cells.length - content.length + 1;
					while (favRow.cells.length > content.length) favRow.deleteCell(favRow.cells.length - 1);
					for (var i = 0; i < content.length; i++)
					{
						var favCell = favRow.cells[i];
						if (!favCell)
						{
							favCell = favRow.insertCell(-1);
						}
						if (favRow._cellContent[i] !== content[i])
							favCell.innerHTML = content[i];
						favCell.colSpan = favColSpan;
					}
					favRow._cellContent = content;
					favRow.style.display = "";
				}
			}
		}

		for (var name in ui.tableState.paramRows)
		{
			if (!currentParamNames[name])
			{
				var obsoleteRow = ui.tableState.paramRows[name];
				obsoleteRow.parentNode.removeChild(obsoleteRow);
				delete ui.tableState.paramRows[name];
			}
		}

		for (var name in ui.tableState.spotRows)
		{
			if (!currentSpotNames[name])
			{
				var obsoleteRow = ui.tableState.spotRows[name];
				obsoleteRow.parentNode.removeChild(obsoleteRow);
				delete ui.tableState.spotRows[name];
			}
		}

		for (var name in ui.tableState.favoriteSpotRows)
		{
			if (!currentFavoriteSpotNames[name])
			{
				var obsoleteRow = ui.tableState.favoriteSpotRows[name];
				obsoleteRow.parentNode.removeChild(obsoleteRow);
				delete ui.tableState.favoriteSpotRows[name];
			}
		}

		// Nothing favorited yet -- hide the whole section (heading, real-time
		// toggle, and table) rather than showing an empty table with a
		// placeholder row; there's nothing to toggle real-time updates for
		// either. Reappears the moment a star is toggled on elsewhere on the page.
		var hasFavorites = false;
		for (var name in ui.tableState.favoriteSpotRows) { hasFavorites = true; break; }
		document.getElementById('favorites-section').style.display = hasFavorites ? '' : 'none';

		ui.populateVersion();
		ui.populateUptime();
		document.getElementById("paramDownload").href = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(params, null, 2));
		document.getElementById("spinner-div").style.visibility = "hidden";
		ui.refreshParamSaveButtonState();
	},

	/** @brief Adds row to a table
	 * If table has multiple columns and only one cell value is
	 * provided, the cell is spanned across entire table
	 * @param table DOM object of table
	 * @param content Array of strings with contents for each cell */
	addRow: function(table, content, visible)
	{
		var tr = table.insertRow(-1); //add row to end
		tr.style.display = visible ? "" : "none";
		var colSpan = table.rows[0].cells.length - content.length + 1;

		for (var i = 0; i < content.length; i++)
		{
			var cell = tr.insertCell(-1);
			cell.colSpan = colSpan;
			cell.innerHTML = content[i];
		}
	},

	/** @brief fill out version box in the bottom left corner of the screen.
	 * This is the only place the web interface's own version lives -- there
	 * used to also be a GET /version endpoint on the .ino side reporting a
	 * second, independent hardcoded copy of the same string, but nothing in
	 * the UI ever called it. Removed rather than fetched from, since fetching
	 * it would just trade "two hardcoded copies that can drift" for "an extra
	 * round-trip to fetch a value that only changes on release" -- not worth
	 * it for one string. */
	populateVersion: function()
	{
		var versionDiv = document.getElementById("version");
		versionDiv.innerHTML = "";
		var firmwareVersion = String(paramsCache.get('version'));
		versionDiv.innerHTML += "firmware : " + firmwareVersion + "<br>";
		versionDiv.innerHTML += "web : v2.3"
	},

	/** @brief format a duration in milliseconds as a short "3d 4h" / "12m 5s" style
	 * string -- picks the two largest non-zero units so it always stays compact
	 * enough to fit in the navbar regardless of how long the inverter's been up. */
	formatUptime: function(ms)
	{
		var totalSeconds = Math.floor(ms / 1000);
		var days = Math.floor(totalSeconds / 86400);
		var hours = Math.floor((totalSeconds % 86400) / 3600);
		var minutes = Math.floor((totalSeconds % 3600) / 60);
		var seconds = totalSeconds % 60;

		if (days > 0) return days + 'd ' + hours + 'h';
		if (hours > 0) return hours + 'h ' + minutes + 'm';
		if (minutes > 0) return minutes + 'm ' + seconds + 's';
		return seconds + 's';
	},

	/** @brief fill out the uptime footer pinned to the bottom of the navbar.
	 * The "uptime" spot value is reported in centiseconds (ms/10), not
	 * milliseconds -- see the firmware's systick reporting -- so it's scaled
	 * back up before formatting. */
	populateUptime: function()
	{
		var uptimeDiv = document.getElementById("uptime-footer");
		var uptimeCentiseconds = paramsCache.get('uptime');
		if (uptimeCentiseconds === null || uptimeCentiseconds === undefined)
		{
			uptimeDiv.innerHTML = "";
			return;
		}
		uptimeDiv.innerHTML = "uptime : " + ui.formatUptime(uptimeCentiseconds * 10);
	},

	/** @brief If beta features are visible, hide them. If hidden, show them.
	 * Toggles the native `hidden` property rather than forcing a specific
	 * style.display value -- the beta-feature link is an <a>, naturally
	 * `display: inline`; forcing it to "block" would push it onto its own
	 * line instead of sitting inline with its neighbors like the non-beta
	 * buttons around it. */
	toggleBetaFeaturesVisibility: function() {
		var betaFeatures = document.getElementsByClassName('beta-feature');
        var betaFeaturesCheckbox = document.getElementById('beta-features-checkbox');

		for ( var i = 0; i < betaFeatures.length; i++ )
		{
			betaFeatures[i].hidden = !betaFeaturesCheckbox.checked;
		}
	},

	/** @brief turn the periodic background refresh on/off. */
	setAutoReload: function(enable)	{
      var autoReloadCheckbox = document.getElementById('auto-reload-checkbox');

      ui.autoRefreshEnabled = enable;
      clearTimeout(ui.refreshTimer);
      if (enable) {
        autoReloadCheckbox.checked = true;
        ui.refresh();
      }
      else {
        autoReloadCheckbox.checked = false;
        ui.refreshInFlight = false;
        // clearTimeout() above only stops the *next* scheduled tick -- a
        // request already in flight from the current one (e.g. the "json"
        // dump this same refresh cycle kicked off) keeps running regardless,
        // and can end up contending with whatever fast poller (favorites-live,
        // plot) is about to start firing its own requests. Left alone, that
        // contention can be enough for the stale request to blow past its own
        // timeout and surface a false "communication problem" error despite
        // the fast poller working fine. See inverter.cancelPending()'s comment.
        inverter.cancelPending();
      }
	},

	/** @brief Hide (or reveal) the "Auto reload" toggle -- used specifically by
	 * plot mode and favorites-live, since clicking it while either is active would
	 * bypass pauseAutoReload()'s tracking and start the full 2s poll running
	 * concurrently with whichever fast loop owns the refresh cycle right now.
	 * visibility, not display: the div keeps its layout space either way, so
	 * nothing in the navbar shifts or flickers when this toggles. */
	setAutoReloadControlVisible: function(visible)
	{
		document.getElementById('auto-reload-toggle-div').style.visibility = visible ? '' : 'hidden';
	},

	/** @brief Pause auto-reload on behalf of some mode that needs the inverter's
	 * undivided attention for a while (plot, favorites-live, a firmware update, a
	 * hard reset) -- remembering whatever it was set to first, so resumeAutoReload()
	 * can put it back afterward instead of unconditionally forcing it back on. Without
	 * this, a user who had deliberately turned Auto reload off before starting one of
	 * those would find it silently back on once it finished -- their own preference
	 * got clobbered rather than restored. */
	autoReloadPaused: false,
	autoReloadEnabledBeforePause: false,
	pauseAutoReload: function()
	{
		if (ui.autoReloadPaused) return; // already paused by something else; keep the original saved value
		ui.autoReloadEnabledBeforePause = ui.autoRefreshEnabled;
		ui.autoReloadPaused = true;
		ui.setAutoReload(false);
	},

	/** @brief counterpart to pauseAutoReload() -- restores whatever it was before, rather
	 * than assuming it should always end up back on. */
	resumeAutoReload: function()
	{
		if (!ui.autoReloadPaused) return;
		ui.autoReloadPaused = false;
		if (ui.autoReloadEnabledBeforePause) ui.setAutoReload(true);
	},

	setEditMode: function(enabled) {
		ui.editMode = enabled;
		var contentWrapper = document.getElementById('content-wrapper');
		if (!contentWrapper) return;
		if (enabled) {
			contentWrapper.classList.add('ui-edit-mode');
			clearTimeout(ui.editModeTimer);
			ui.editModeTimer = setTimeout(ui.checkEditModeTimeout, 1500);
		} else {
			contentWrapper.classList.remove('ui-edit-mode');
			clearTimeout(ui.editModeTimer);
			if (ui.autoRefreshEnabled)
			{
				clearTimeout(ui.refreshTimer);
				ui.refreshTimer = setTimeout(ui.refresh, ui.refreshIntervalMs);
			}
		}
	},

	/** @brief re-checks focus instead of blindly clearing edit mode, so the "you're editing"
	 * state (and the paused auto-refresh behind it) doesn't flicker off mid-edit for a field
	 * that's been focused longer than one timeout window */
	checkEditModeTimeout: function() {
		var tableParam = document.getElementById('params');
		var paramFields = tableParam.querySelectorAll('input, select');
		var stillEditing = false;
		for (var i = 0; i < paramFields.length; i++) {
			if (paramFields[i] === document.activeElement) {
				stillEditing = true;
				break;
			}
		}

		if (stillEditing) {
			ui.editModeTimer = setTimeout(ui.checkEditModeTimeout, 1500);
		} else {
			ui.setEditMode(false);
		}
	},

	/** @brief Show a neutral "still connecting" state in the notification bar -- used only
	 * while waiting on the very first response from the inverter, before we know whether
	 * there's actually a problem. */
	showConnectingBar: function() {
		var bar = document.getElementById('communication-error-bar');
		bar.classList.add('is-connecting');
		bar.querySelector('p').textContent = 'Connecting...';
		bar.style.display = 'block';
	},

	/** @brief Show notification bar
	 * @param failureType 'network' if this device never got a response from the ESP
	 * itself (e.g. its WiFi moved to a different network), 'stm' if the ESP responded
	 * but couldn't get anything out of the STM. Defaults to 'stm' since that's the
	 * more common case and the safer assumption if the type is ever missing. */
	showCommunicationErrorBar: function(failureType) {
		var bar = document.getElementById('communication-error-bar');
		bar.classList.remove('is-connecting');
		bar.querySelector('p').textContent = failureType === 'network'
			? 'Cannot reach the ESP32. Check that this device is still connected to its WiFi network.'
			: 'Communication problem between ESP and STM';
		bar.style.display = 'block';
	},

	/** @brief Hide notification bar */
	hideCommunicationErrorBar: function() {
		var bar = document.getElementById('communication-error-bar');
		bar.classList.remove('is-connecting');
		bar.style.display = 'none';
	},

	/**
	 * ~~~ DASHBOARD ~~~
	 */

    /** @brief refresh the data in the status box (top left corner of dashboard page) */
	refreshStatusBox: function()
	{

		var statusDiv = document.getElementById('top-left');

		var status = paramsCache.get('status');

		if ( status == null ){
			// Once a fetch has actually failed, stop showing the static loading
			// spinner baked into the markup -- the communication-error bar already
			// covers this, and a perpetually-spinning gif is misleading once we
			// know the request failed rather than still being in flight. If we've
			// already shown real data before, leave it in place rather than
			// wiping it out over what might just be one dropped poll.
			if ( paramsCache.failedFetchCount > 0 && !ui.tableState.statusInitialized )
			{
				statusDiv.innerHTML = '<p>No data from inverter</p>';
			}
			return;
		}

		var values = {
			status: status,
			opmode: paramsCache.get('opmode'),
			lasterr: paramsCache.get('lasterr'),
			udc: paramsCache.get('udc'),
			tmphs: paramsCache.get('tmphs')
		};

		if (!ui.tableState.statusInitialized)
		{
			statusDiv.innerHTML = "";

			var rowDefs = [
				[ 'status', 'Status' ],
				[ 'opmode', 'Opmode' ],
				[ 'lasterr', 'Last error' ],
				[ 'udc', 'Battery voltage (udc)' ],
				[ 'tmphs', 'Inverter temperature' ]
			];

			var tbl = document.createElement('table');
			var tbody = document.createElement('tbody');
			ui.tableState.statusCells = {};
			ui.tableState.statusRows = {};

			for (var i = 0; i < rowDefs.length; i++)
			{
				var tr = document.createElement('tr');
				var labelTd = document.createElement('td');
				labelTd.appendChild(document.createTextNode(rowDefs[i][1]));
				tr.appendChild(labelTd);
				var valueTd = document.createElement('td');
				tr.appendChild(valueTd);
				tbody.appendChild(tr);
				ui.tableState.statusCells[rowDefs[i][0]] = valueTd;
				ui.tableState.statusRows[rowDefs[i][0]] = tr;
			}

			tbl.appendChild(tbody);
			statusDiv.appendChild(tbl);

			ui.tableState.statusInitialized = true;
		}

		for (var key in values)
		{
			var cell = ui.tableState.statusCells[key];
			var row = ui.tableState.statusRows[key];
			if (values[key] === undefined || values[key] === null)
			{
				row.style.display = 'none';
				continue;
			}
			row.style.display = '';
			var text = String(values[key]);
			if (cell.textContent !== text)
				cell.textContent = text;
		}
    },

    /** @brief execute command entered in the command box on the dashboard */
    dashboardCommand: function()
    {
    	// Get command entered
    	var commandinput = document.getElementById('commandinput').value;
    	// Get output box
    	var commandoutput = document.getElementById('commandoutput');
    	inverter.sendCmd(commandinput, function(reply){
            commandoutput.innerHTML += reply + "<br>";
            // Scroll output if needed
    	    commandoutput.scrollTop = commandoutput.scrollHeight;
    	});
    },

    /** @brief get error messages from inverter and put them in the messages box on the dashboard page */
    refreshMessagesBox: function(){
    	var messageBox = document.getElementById('message');
    	inverter.sendCmd('errors', function(reply){
            messageBox.innerHTML = reply;
    	});
    },


    /**
     * ~~~ UPDATE ~~~
     */

    /** @brief uploads file to web server, if bin-file uploaded, starts a firmware upgrade */
	uploadFirmwareFile: function()
	{
		// disable auto updates so as to not interrupt the update process
		ui.pauseAutoReload();

		modal.emptyModal('small');
		modal.showModal('small');

		var uploadFirmwareFileRequest = new XMLHttpRequest();
		var form = document.getElementById('upload-firmware-form');

		if (form.getFormData)
			var fd = form.getFormData();
		else
			var fd = new FormData(form);
		var file = document.getElementById('update-firmware-file').files[0].name;

		uploadFirmwareFileRequest.onload = function()
		{
			modal.appendToModal('small', '<p>Installing firmware...</p>');
			modal.appendToModal('small', '<div id="progress" class="graph"><div id="upload-firmware-bar" style="width: 0"></div></div>');

			if (file.endsWith(".bin"))
			{
				ui.runUpdateStep(-1, "/" + file);
			}
			else {
				modal.hideModal('small');
				alert('Error, wrong file type. You must use the "stm32_foc.bin" or "stm32_sine.bin" file to update the firmware');
				// Rejected before an update actually started, so nothing else will
				// ever resume auto-reload for this attempt -- do it here instead of
				// leaving it paused for the rest of the session.
				ui.resumeAutoReload();
			}
			document.getElementById("upload-firmware-bar").innerHTML = "<p>Upload complete</p>";
			document.getElementById("upload-firmware-bar").style.width = "100%";
		}

		uploadFirmwareFileRequest.open("POST", "/edit");
		uploadFirmwareFileRequest.send(fd);
	},

	/** @brief Runs a step of a firmware upgrade
	 * Step -1 is resetting controller
	 * Steps i=0..n send page i
	 * @param step step to execute
	 * @param file file path of upgrade image on server */
	runUpdateStep: function(step, file)
	{
		var runUpdateRequest = new XMLHttpRequest();
		runUpdateRequest.onload = function()
		{
			step++;
			var uploadFirmwareBar = document.getElementById("upload-firmware-bar");
			var result = JSON.parse(this.responseText);
			var totalPages = result.pages;
			var progress = Math.round(100 * step / totalPages);
			uploadFirmwareBar.style.width = progress + "%";
			uploadFirmwareBar.innerHTML = "<p>" +  progress + "%</p>";
			if (step < totalPages)
				ui.runUpdateStep(step, file);
			else
			{
				uploadFirmwareBar.innerHTML = "<p>Update Done!</p>";
				// Previously just a one-off ui.refresh() -- since that doesn't touch
				// ui.autoRefreshEnabled, and pauseAutoReload() back in
				// uploadFirmwareFile() left it false, the recurring 2s poll never
				// came back on its own after this. resumeAutoReload() restores
				// whatever it was before the update started; the explicit refresh()
				// alongside it is just to show the post-update state immediately.
				setTimeout(function() { modal.hideModal('small'); ui.resumeAutoReload(); ui.refresh(); }, 3000);
				var xhr=new XMLHttpRequest();
				xhr.open("DELETE", "/edit?f="+file);
				xhr.send();
			}
		}
		runUpdateRequest.open("GET", "/fwupdate?step=" + step + "&file=" + file);
		runUpdateRequest.send();
	},


	/** @brief uploads file to web server, if bin-file uploaded, starts a firmware upgrade */
	uploadFile: function()
	{
		var xmlhttp = new XMLHttpRequest();
		var form = document.getElementById('uploadform');

		if (form.getFormData)
			var fd = form.getFormData();
		else
			var fd = new FormData(form);
		var file = document.getElementById('updatefile').files[0].name;

		xmlhttp.onload = function()
		{
			// Show popup reporting upload completion
			modal.emptyModal('small');
			modal.appendToModal('small', 'File upload complete');
			modal.showModal('small');
			// Refresh the list of files on the 'files' page
			ui.populateFileList();
			setTimeout(function() { modal.hideModal('small') }, 2000);
		}

		xmlhttp.open("POST", "/edit");
		xmlhttp.send(fd);
	},

    /** @brief show the 'Erase flash' confirmation dialog box */
    showEraseFlashConfirmationDialog: function()
    {
        modal.emptyModal('small');
        var msg = "<p>Are you sure you want to erase the flash?</p>";
        msg += "<div style=\"display:flex\">";
        msg += "<a href=\"/swd/zero\"><button><img src=\"/icon-trash-2.png\">Erase flash</button></a>";
        msg += "<button onclick=\"modal.hideModal('small');\"><img src=\"/icon-x-square.png\">Cancel</button>";
        msg += "</div>";
        modal.appendToModal('small', msg);
        modal.showModal('small');
    },

    /** @brief show the 'Hard resest' confirmation dialog box */
	showHardResetConfirmationDialog: function()
	{
		modal.emptyModal('small');
        var msg = "<p>Are you sure you want to perform a hard reset?</p>";
        msg += "<div style=\"display:flex\">";
        msg += "<button onclick=\"ui.performHardReset();\"><img src=\"/icon-rotate-ccw.png\">Hard reset</button>";
        msg += "<button onclick=\"modal.hideModal('small');\"><img src=\"/icon-x-square.png\">Cancel</button>";
        msg += "</div>";
        modal.appendToModal('small', msg);
        modal.showModal('small');
	},

	/** @brief actually perform a hard reset */
	performHardReset: function()
	{
		// disable automatic refresh while we're resetting
		ui.pauseAutoReload();

		var resetRequest = new XMLHttpRequest();
		resetRequest.onload = function()
		{
			modal.hideModal('small');
			var msg = "<p>Hard reset complete</p>";
			msg += "<div style=\"display:flex\">";
			msg += "<button onclick=\"modal.hideModal('small');\"><img src=\"/icon-x-square.png\">Close</button>";
			msg += "</div>";
			modal.appendToModal('small', msg);
			modal.showModal('small');
			// restore whatever auto-refresh was set to before the reset, rather
			// than unconditionally forcing it back on
			ui.resumeAutoReload();
		};
		resetRequest.open('GET', '/swd/reset?hard', true);
		resetRequest.send();
	},


    /** @brief Show the modal to update the firmware from a file */
    showUpdateFirmwareModal: function()
    {
    	modal.emptyModal('large');
    	modal.setModalHeader('large', "Update firmware from file");
    	var form = `
   	      <form id="update-form">
    	    <a onclick="ui.installFirmwareUpdate();"><button>
    	        <img class="buttonimg" src="/icon-check-circle.png">Install firmware</button></a>
    	  </form>
    	  <div id="progress" class="graph" style="display:none;">
		    <div id="bar" style="width: 0"></div>
		  </div>
    	`;
    	modal.appendToModal('large', form);
    	modal.showModal('large');
    },

    /** Over-the-air updates */

    /** @brief fetch a list of firmware release available from Github */
    populateReleasesDropdown: function(selectId)
    {
    	var releases = undefined;
    	var getReleasesRequest = new XMLHttpRequest();
    	var select = document.getElementById(selectId);

    	getReleasesRequest.onload = function()
    	{
    		var releases = JSON.parse(this.responseText);

    		for ( let r = 0; r < releases.length; r++ )
    		{
    			// each release can have multiple assets (sine vs foc), step through them
    			for ( let a = 0; a < releases[r].assets.length; a++ )
    			{
    				if ( releases[r].assets[a].name.endsWith('.bin') )
    				{
    					var rName = releases[r].tag_name + " : " + releases[r].assets[a].name;
    					var rUrl = releases[r].assets[a].browser_download_url;
        				var selection = "<option value=\"" + rUrl + "\">" + rName + "</option>";
        				select.innerHTML += selection;
    				}

    			}
    		}
    	};

    	getReleasesRequest.onerror = function()
		{
			alert("error");
		};

		getReleasesRequest.open("GET", ui.githubFirmwareReleaseURL, true);
		getReleasesRequest.send();
    },

    /** @brief bring up the modal for installing a new firmware over-the-air */
    showOTAUpdateFirmwareModal: function() {
    	// empty the modal in case there's still something in there
    	modal.emptyModal('large');
    	modal.setModalHeader('large', 'Over the air firmware update');

    	// Insert the form
    	var form = `
    	  <form id="ota-update-form">
    	    <p>Choose a release to install</p>
    	    <select id="ota-release"></select>
    	    <a onclick="ui.installOTAFirmwareUpdate();"><button>
    	        <img class="buttonimg" src="/icon-check-circle.png">Install firmware</button></a>
    	  </form>
          <div id="ota-release-selected-div"></div>
    	  <div id="progress" class="graph">
		    <div id="upload-firmware-bar" style="width: 0"></div>
		  </div>
    	`;
    	modal.appendToModal('large', form);

    	// get list of available releases
    	ui.populateReleasesDropdown('ota-release');

        modal.showModal('large');
    },

    /** @brief install over-the-air update */
    installOTAFirmwareUpdate: function()
    {
    	console.log("installOTAFirmwareUpdate start");
    	// get release selected
    	var releaseURL = document.getElementById('ota-release').value;

    	// hide the form
    	document.getElementById('ota-update-form').style.display = 'none';

    	// Display what version we're installing
    	var otaReleaseSelectedDiv = document.getElementById('ota-release-selected-div');
    	otaReleaseSelectedDiv.innerHTML += "<p>Installing firmware from " + releaseURL;

    	// fetch the release
    	var releaseRequest = new XMLHttpRequest();
    	releaseRequest.responseType = "blob";
    	releaseRequest.onload = function()
    	{
    		var releaseBlob = releaseRequest.response;
    		// build form we will submit to /edit to upload the file blob
    		var editFormData = new FormData();
    		editFormData.append("updatefile", releaseBlob, "stm32.bin");
    		var uploadRequest = new XMLHttpRequest();
    		uploadRequest.onload = function()
    		{
    			// Uploaded successfully -- now actually flash it, same as a
    			// manually-uploaded file does in uploadFirmwareFile().
    			otaReleaseSelectedDiv.innerHTML += "<p>Upload complete, installing...</p>";
    			ui.runUpdateStep(-1, "/stm32.bin");
    		}
    		uploadRequest.open("POST", "/edit");
    		uploadRequest.send(editFormData);
    	}
    	releaseRequest.open("GET", releaseURL);
    	releaseRequest.send();
    },

	/** bootloader */

	swdUpdate: function()
	{
		//
	},


    /**
     * ~~~ PARAMETERS ~~~
     */

	refreshParamSaveButtonState: function()
	{
		// There are two of these buttons in the markup (dashboard + parameters tab); keep both in sync.
		var saveButtons = document.querySelectorAll('button[onclick="ui.showParamsSavedModal();"]');
		for (var i = 0; i < saveButtons.length; i++)
		{
			if (ui.unsavedParamChanges)
			{
				// Amber "needs attention" rather than red "error" -- nothing has failed, it just needs saving.
				saveButtons[i].style.background = '#f0ad4e';
				saveButtons[i].style.color = '#000';
				saveButtons[i].style.borderColor = '#eea236';
			}
			else
			{
				// Clear the overrides so the button falls back to the page's normal green style.
				saveButtons[i].style.background = '';
				saveButtons[i].style.color = '';
				saveButtons[i].style.borderColor = '';
			}
		}
	},

	isCommandSuccessful: function(reply)
	{
		if (typeof reply !== 'string') return false;
		var normalized = reply.toLowerCase();
		if (!normalized) return false;
		if (normalized.indexOf('error') !== -1 || normalized.indexOf('fail') !== -1 || normalized.indexOf('invalid') !== -1 || normalized.indexOf('timeout') !== -1 || normalized.indexOf('denied') !== -1) {
			return false;
		}
		return true;
	},

	applyConfirmedParameterValue: function(param, value)
	{
		var paramEntry = paramsCache.getEntry(param);
		if (paramEntry) {
			paramEntry.value = value;
		}
		var row = ui.tableState.paramRows[param];
		if (!row) return;

		// A bitmask param renders as a group of independent checkboxes rather
		// than a single input/select -- each one needs re-syncing to whichever
		// bit it represents, not just the first checkbox found.
		var bitmaskGroup = row.querySelector('.bitmask-group');
		if (bitmaskGroup)
		{
			var checkboxes = bitmaskGroup.querySelectorAll('input[type=checkbox]');
			for (var i = 0; i < checkboxes.length; i++)
			{
				var bit = Number(checkboxes[i].getAttribute('data-bit'));
				checkboxes[i].checked = !!(value & bit);
			}
			return;
		}

		var input = row.querySelector('input, select');
		if (!input) return;
		if (input.tagName === 'SELECT') {
			input.value = String(value);
		} else {
			input.value = value;
		}
	},

	/** @brief structurally detect a combinable bit-flag enum (e.g. pinswap's
	 * "1=Currents12, 2=SinCos, 4=PWMOutput13, 8=PWMOutput23") as opposed to a
	 * mutually exclusive choice (e.g. opmode's "0=Off, 1=Run, ..., 6=AcHeat")
	 * -- rather than checking whether the param's *current* value happens to
	 * match a single enum key, which is wrong for any real combination (e.g.
	 * pinswap=3) and was the reason bitmask params fell back to an uneditable
	 * read-only list. A sequential/mutually-exclusive enum will almost always
	 * include a non-power-of-two option (opmode has 3, 5, 6; dirmode has 3;
	 * potmode has 3, 6; etc.), so requiring every non-zero key to be a power
	 * of two, with at least 3 of them, reliably tells the two apart for every
	 * enum this firmware currently defines. */
	isBitmaskEnum: function(enums)
	{
		var nonZeroKeys = [];
		for (var key in enums)
		{
			var n = Number(key);
			if (n !== 0) nonZeroKeys.push(n);
		}
		if (nonZeroKeys.length < 3) return false;
		for (var i = 0; i < nonZeroKeys.length; i++)
		{
			if ((nonZeroKeys[i] & (nonZeroKeys[i] - 1)) !== 0) return false;
		}
		return true;
	},

	/** @brief flip a single bit of a bitmask param and write the resulting
	 * combined value -- e.g. toggling "SinCos" on for pinswap while
	 * "Currents12" is already set. */
	toggleBitmaskParam: function(name, bit, checked)
	{
		var entry = paramsCache.getEntry(name);
		var current = (entry && entry.value) || 0;
		var next = checked ? (current | bit) : (current & ~bit);
		ui.showParamUpdateModal(name, next);
	},

	/** @brief escape a string for safe use inside an HTML attribute value. */
	escapeAttr: function(str)
	{
		return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	},

	queueParameterWrite: function(param, value)
	{
		ui.parameterWriteQueue.push({ param: param, value: value });
		ui.unsavedParamChanges = true;
		ui.refreshParamSaveButtonState();
		ui.processParameterWriteQueue();
	},

	processParameterWriteQueue: function()
	{
		if (ui.parameterWriteInFlight || ui.parameterWriteQueue.length === 0) return;
		ui.parameterWriteInFlight = true;
		var nextWrite = ui.parameterWriteQueue.shift();
		var displayValue = nextWrite.value;
		var paramEntry = paramsCache.getEntry(nextWrite.param);
		if (paramEntry && paramEntry.enums) {
			var enumLabel = paramEntry.enums[nextWrite.value];
			if (enumLabel) {
				displayValue = nextWrite.value + ' (' + enumLabel + ')';
			}
		}
		modal.emptyModal('small');
		modal.showModal('small');
		modal.appendToModal('small', 'Setting ' + modal.escapeHtml(nextWrite.param) + ' to ' + modal.escapeHtml(displayValue) + "<br>");
		var command = 'set ' + nextWrite.param + ' ' + nextWrite.value;
		inverter.sendCmd(command, function(reply)
		{
			modal.appendToModal('small', modal.escapeHtml(reply));
			if (ui.isCommandSuccessful(reply)) {
				ui.applyConfirmedParameterValue(nextWrite.param, nextWrite.value);
			} else {
				ui.unsavedParamChanges = true;
			}
			ui.parameterWriteInFlight = false;
			ui.refreshParamSaveButtonState();
			ui.processParameterWriteQueue();
		});
	},

    /** @brief Show modal box with the result of parameter update */
    showParamUpdateModal: async function(param, value)
    {
		ui.queueParameterWrite(param, value);
		await sleep(2000);
		modal.hideModal('small');
    },

    /** @brief Show confirmation that params have been saved */
    showParamsSavedModal: async function()
    {
    	modal.emptyModal('small');
    	modal.appendToModal('small', '<p style="padding:20px;text-align:center;">Saving parameters...</p>');
    	modal.showModal('small');
	inverter.sendCmd('save', function(reply)
		{
			if (ui.isCommandSuccessful(reply)) {
				ui.unsavedParamChanges = false;
				ui.refreshParamSaveButtonState();
				modal.emptyModal('small');
				var msg = "<p style=\"padding:20px;text-align:center;\">Parameters saved</p>";
				modal.appendToModal('small', msg);
			} else {
				modal.emptyModal('small');
				var msg = "<p style=\"padding:20px;text-align:center;\">Save failed</p>";
				modal.appendToModal('small', msg);
				modal.appendToModal('small', '<p>' + modal.escapeHtml(reply) + '</p>');
			}
		});
    	await sleep(2000);
    	modal.hideModal('small');
    },

    /** @brief Show a modal box asking user to confirm if they wish to restore params to those saved in flash */
	showRestoreParamsFromFlashConfirmationModal: function()
	{
		modal.emptyModal('small');
		var msg = "<p>Are you sure you want to discard any unsaved parameter settings and revert to the last saved state?";
		msg += "<div style=\"display:flex;\">";
		msg += "<button onclick=\"ui.restoreParamsFromFlash();\"><img class=\"buttonimg\" src=\"/icon-rotate-ccw.png\">Restore</button>";
		msg += "<button onclick=\"modal.hideModal('small');\"><img class=\"buttonimg\" src=\"/icon-x-square.png\">Cancel</button>";
		msg += "</div>";
		modal.appendToModal('small', msg);
		modal.showModal('small');
	},

	/** @brief Roll back any changes made to params to last saved state */
	restoreParamsFromFlash: function()
	{
		modal.hideModal('small');
		ui.sendCmd('load');
		ui.unsavedParamChanges = false;
		ui.refreshParamSaveButtonState();
		ui.refresh();
	},

    /** @brief Send params to the online Parameter Database */
	parameterSubmit: function()
	{
		inverter.getParamList(function(values)
		{
			document.getElementById("parameters_json").value = paramsCache.getJson();
			document.getElementById("paramdb").submit();
		}, true);
	},

	/** @brief toggles visibility of parameter category
	 * @param name name of category to show/hide */
	toggleVisibility: function(name)
	{
		var rows = document.getElementById("params").rows;
		var found = false;
		ui.categoryVisible[name] = false;

		for (var i = 0; i < rows.length; i++)
		{
			if (found)
			{
				if (rows[i].cells.length > 1)
					rows[i].style.display = rows[i].style.display == "" ? "none" : "";
				else
					found = false;
			}

			if (!found)
			{
				found = rows[i].cells.length == 1 && (rows[i].cells[0].innerText.replace(/[\n\r]/g, '').endsWith(name) || !name);

				if (found)
				{
					var str = rows[i].cells[0].firstChild.firstChild.nodeValue;
					rows[i].cells[0].firstChild.firstChild.nodeValue = (str.startsWith('-') ? '+' : '-') + str.substring(1);
				}
			}
		}
	},

	/** @brief Loads a parameterset from json file and sends each parameter to the inverter */
	loadParametersFromFile: function()
	{
	    modal.setModalHeader('large', "Loading parameters");
	    modal.emptyModal('large');
	    modal.showModal('large');

		var file = document.getElementById('paramfile');

		if(file.files.length)
		{
			var reader = new FileReader();

			reader.onload = function(e)
			{
				var params = JSON.parse(e.target.result);
				inverter.setParam(params, 0);
			};

			reader.readAsBinaryString(file.files[0]);
		}
	},

	/** @brief fetch a parameter set from the Parameter database */
	parameterDatabaseFetchParameterSet: function(token, replyFunc)
	{
		var fetchTokenRequest = new XMLHttpRequest();
		var req = "https://openinverter.org/parameters/api.php?token=" + token;

		fetchTokenRequest.onload = function()
		{
			var params =  JSON.parse(this.responseText);
			replyFunc(params);
		}

		fetchTokenRequest.onerror = function()
		{
			alert("error");
		}

		fetchTokenRequest.open("GET", req, true);
		fetchTokenRequest.send();
	},

	/** @brief show the dialog allowing the user to subscribe to a parameter set from the Parameter Database */
	showSubscribeModal: function()
	{
		modal.emptyModal('large');
    	modal.setModalHeader('large', "Subscribe to parameter set");
    	var form = `
    	  <p>The Parameter Database is a way for OpenInverter community members to share parameter settings with each other.
    	  Community members may upload their parameter settings, along with other key information (e.g., inverter and motor type), to the database.
    	  This provides a single place to use as a reference when trying to determine the correct parameters to use for your hardware.</p>
    	  <p>You can browse the Parameter Database <a href="https://openinverter.org/parameters/">here</a>.</p>
    	  <p>You may choose to 'subscribe' to a parameter set. Your inverter will automatically synchronise its settings with those in the Parameter Database as they are adjusted and refined.

    	  Enter the subscription token for the parameter set you wish to subscribe to in the box below.</p>
    	  <p>Note: your inverter needs internet access for this feature to work.</p>

   	      <form id="parameter-subscribe-form">
   	          Subscription token : <input id="subscription-token" type="text" size="40">
    	      <a onclick="ui.parameterDatabaseSubscribe();"><button>
    	          <img class="buttonimg" src="/icon-check-circle.png">Subscribe</button></a>
    	  </form>

    	  <div id="progress" class="graph" style="display:none;">
		    <div id="bar" style="width: 0"></div>
		  </div>
    	`;
    	modal.appendToModal('large', form);
    	modal.showModal('large');
	},


	/** @brief create subscription.js file with token and timestamp */
	parameterDatabaseSaveSubscription: function(token, timestamp)
	{
		var saveSubscriptionRequest = new XMLHttpRequest();
		var formData = new FormData();
		var subs = "subscription = { 'timestamp': '" + timestamp + "', 'token': '" + token + "' };";
		var blob = new Blob([subs], { type: "text/javascript"});
		formData.append("file", blob, "subscription.js");
		saveSubscriptionRequest.open("POST", "/edit");
		saveSubscriptionRequest.send(formData);
		//FIXME handle error
	},

	/** @brief subscribe to a parameter set from the Parameter Database.
	 *
	 * This function creates a file called subscription.js on the spiffs
	 * filesystem, with contents that look like this:
	 *     subscription = { 'timestamp': <timestamp>, 'token': <token> }
	 *
	 * token : token identifying a parameter set in the Parameter Database
	 * timestamp : timestamp the above parameter set was last updated.
	 */
	parameterDatabaseSubscribe: function()
	{
		// Get the token entered by the user
		var subscriptionToken = document.getElementById('subscription-token').value;

		modal.emptyModal('large');
		modal.appendToModal('large', "<p>Applying parameter set " + modal.escapeHtml(subscriptionToken));

		// Fetch the parameter set from the Parameter Database
		ui.parameterDatabaseFetchParameterSet(subscriptionToken,
			function(params)
			{
				// Save subscription.js file to spiffs
				ui.parameterDatabaseSaveSubscription(subscriptionToken, params.timestamp);

				// Apply the params to the inverter
				inverter.setParam(params, 0);
			});
	},

	/** @brief pop up modal asking user to confirm that they wish to cancel
	 * their subscription to parameter set.
	 */
	parameterDatabaseShowUnsubscribeDialog: function()
	{
		modal.emptyModal('small');
		var msg = "<p>Are you sure you want to unsubscribe from the Parameter Database parameter set?</p>";
        msg += "<div style=\"display:flex\">";
        msg += "<button onclick=\"ui.parameterDatabaseCancelSubscription();\"><img src=\"/icon-trash-2.png\">Unsubscribe</button>";
        msg += "<button onclick=\"modal.hideModal('small');\"><img src=\"/icon-x-square.png\">Cancel</button>";
        msg += "</div>";
        modal.appendToModal('small', msg);
        modal.showModal('small');
	},

	parameterDatabaseCancelSubscription: function()
	{
		ui.deleteFile('/subscription.js');
		modal.hideModal('small');
	},

	/** @brief Pull down the parameter set from the Parameter Database. If there are updates,
	 * ask the user if they want to apply them.
	 */
	parameterDatabaseCheckForUpdates: function()
	{
		console.log("Checking for parameter database updates");
		if (subscription)
		{
			// Fetch the latest param set from the db
			ui.parameterDatabaseFetchParameterSet(subscription.token,
				function(params)
				{
					if ( subscription.timestamp != params.timestamp )
					{
						console.log("Found updates in the parameter database");
						// Show modal asking if params should be updated
						modal.emptyModal('small');
						var msg = "<p>A new version of the parameter set you are subscribed to in the Parameter Database is available. ";
						msg += "Would you like to apply this update to the inverter?</p>";
						msg += "<div style=\"display:flex\">";
						msg += "<button onclick=\"ui.parameterDatabaseApplyUpdates();\"><img src=\"/icon-check-circle.png\">Apply</button>";
						msg += "<button onclick=\"modal.hideModal('small');\"><img src=\"/icon-x-square.png\">Cancel</button>";
						modal.appendToModal('small', msg);
						modal.showModal('small');

						// Save new params for later use
						ui.paramUpdates = params;
					}
				});
		}
	},

	parameterDatabaseApplyUpdates: function()
	{
		modal.hideModal('small');
		modal.emptyModal('large');
		modal.setModalHeader('large', 'Applying updates from Parameter Database');
		modal.showModal('large');
		inverter.setParam(ui.paramUpdates, 0);
		ui.parameterDatabaseSaveSubscription(subscription.token, ui.paramUpdates.timestamp);
	},

/*
	checkSubscribedParameterSet: function()
	{
		if (subscription)
		{
			ui.checkToken(subscription.token, 'Checking your parameter subscription ' + subscription.token, false);
		}
	},
*/

	/* If a valid token is entered, the belonging dataset is downloaded
	 * and applied to the inverter. Token and timestamp are saved to ESP filesystem
	 * Token example 5f4d8fa6-b6a4-4f87-9a28-4363bdac5dc9 */
/*
	checkToken: function(token, message, forceUpdate)
	{
		var expr = /^[0-9a-f]{8}\-[0-9a-f]{4}\-[0-9a-f]{4}\-[0-9a-f]{4}\-[0-9a-f]{12}$/i;

		if (expr.test(token))
		{
			var xmlhttp = new XMLHttpRequest();
			var req = "https://openinverter.org/parameters/api.php?token=" + token;

			document.getElementById("parameters_token").value = token;

			xmlhttp.onload = function()
			{
				var params = JSON.parse(this.responseText);
				var timestamp = params.timestamp;

				delete params['timestamp'];
				document.getElementById("token").value = token;

				if (subscription && subscription.timestamp == timestamp && !forceUpdate)
				{
					document.getElementById("message").innerHTML += "Parameters up to date\r\n";
				}
				else if (forceUpdate || confirm("Parameter set updated, apply?"))
				{
					document.getElementById("message").innerHTML += "Applying new parameter set from " + timestamp + "\r\n";

					inverter.setParam(params, 0);

					var uploadRequest = new XMLHttpRequest();
					var formData = new FormData();
					var subs = "subscription = { 'timestamp': '" + timestamp + "', 'token': '" + token + "' };";
					var blob = new Blob([subs], { type: "text/javascript"});
					formData.append("file", blob, "subscription.js");
					uploadRequest.open("POST", "/edit");
					uploadRequest.send(formData);
				}
			};

			xmlhttp.onerror = function()
			{
				alert("error");
			};

			xmlhttp.open("GET", req, true);
			xmlhttp.send();
		}
		else
		{
			var uploadRequest = new XMLHttpRequest();
			var formData = new FormData();
			var subs = "subscription = false;";
			var blob = new Blob([subs], { type: "text/javascript"});
			formData.append("file", blob, "subscription.js");
			uploadRequest.open("POST", "/edit");
			uploadRequest.send(formData);
		}
	},
*/

	/**
	 * ~~~ SPOT VALUES ~~~
	 */


	/**
	 * ~~~ PLOT & GAUGE ~~~
	 */


    /** @brief Add new field chooser to plot configuration form */
	addPlotItem: function()
	{
		// Get the form
		var plotFields = document.getElementById("plotConfiguration");

		// container for the two drop downs
		var selectDiv = document.createElement("div");
		selectDiv.classList.add('plotField');
		plotFields.appendChild(selectDiv);

		// Create a drop down and populate it with the possible spot values
		var selectSpotValue = document.createElement("select");
		selectSpotValue.classList.add('plotFieldSelect');
		for ( var key in paramsCache.getData() )
		{
			if ( ! paramsCache.getEntry(key).isparam )
			{
				var option = document.createElement("option");
				option.value = key;
				option.text = key;
				selectSpotValue.appendChild(option);
			}
		}
		selectDiv.appendChild(selectSpotValue);

		// Create the left/right drop down
		var selectLeftRight = document.createElement("select");
		selectLeftRight.classList.add("leftright");

		var optionLeft = document.createElement("option");
		optionLeft.value = 'left';
		optionLeft.text = 'left';
		selectLeftRight.appendChild(optionLeft);

		var optionRight = document.createElement("option");
		optionRight.value = 'right';
		optionRight.text = 'right';
		selectLeftRight.appendChild(optionRight);
		selectDiv.appendChild(selectLeftRight);

		// Add the delete button
		var deleteButton = document.createElement("button");
		var deleteButtonImg = document.createElement('img');
		deleteButtonImg.src = '/icon-trash.png';
		deleteButton.appendChild(deleteButtonImg);
		deleteButton.onclick = function() { this.parentNode.remove(); };
		selectDiv.appendChild(deleteButton);
	},

    /** @brief get the current configuration of the plot. I.e., what values should it show. */
	getPlotItems: function()
	{
		var items = {};
    	items.names = new Array();
	    items.axes = new Array();
		var formItems = document.forms["plotConfiguration"].elements;
		for ( var i = 0; i < formItems.length; i++ )
		{
            // Gather up field selections
			if ( formItems[i].type === 'select-one' && formItems[i].classList.contains('plotFieldSelect') )
			{
				items.names.push(formItems[i].value);
			}

			// Gather up left/right selections
			if ( formItems[i].type === 'select-one' && formItems[i].classList.contains('leftright') )
			{
				items.axes.push(formItems[i].value);
			}
		}
        return items;
	},

	/**
	 * DATA LOGGER
	 */

	/**
	 * CAN MAPPING
	 */

	/** @brief Add a CAN Mapping */
	canMapping: function()
	{
		// fetch values from form
		var direction = document.getElementById('txrx').value;
		var name = document.getElementById('add-can-mapping-spot-value-drop-down').value;
		var canid = document.getElementById('canid').value;
	    var canpos = document.getElementById('canpos').value;
	    var canbits = document.getElementById('canbits').value;
	    var cangain = document.getElementById('cangain').value;
	    // send new CAN mapping to inverter
	    inverter.canMapping(direction, name, canid, canpos, canbits, cangain);
	    // hide form
	    modal.hideModal('can-mapping');
	    // refresh CAN mapping table
	    ui.populateExistingCanMappingTable();
	},

	/** @brief Populate the table of existing CAN mappings */
	populateExistingCanMappingTable: function()
	{
		var existigCanMappingTable = document.getElementById("existingCanMappingTable");
		// emtpy the table
		while (existigCanMappingTable.rows.length > 1) existigCanMappingTable.deleteRow(1);
		inverter.getParamList(function(values) {
			for (var name in values) {
				var param = values[name];
				if (typeof param.canid !== 'undefined'){
					var tr = existigCanMappingTable.insertRow(-1);
					// name of spot value
					var canNameCell = tr.insertCell(-1);
					canNameCell.innerHTML = name;
					// tx/rx
					var canTxRxCell = tr.insertCell(-1);
					canTxRxCell.innerHTML = param.isrx ? "Receive" : "Transmit";;
					// canid
					var canIdCell = tr.insertCell(-1);
		        	canIdCell.innerHTML = param.canid;
		        	// canoffset
					var canOffsetCell = tr.insertCell(-1);
		        	canOffsetCell.innerHTML = param.canoffset;
		        	// canlength
					var canLengthCell = tr.insertCell(-1);
		        	canLengthCell.innerHTML = param.canlength;
		        	// cangain
					var canGainCell = tr.insertCell(-1);
		        	canGainCell.innerHTML = param.cangain;
		        	// delete button -- see populateFileList()'s delete button for why
		        	// this is built via DOM APIs/addEventListener rather than an
		        	// onclick="" string with `name` spliced in.
					var canDeleteCell = tr.insertCell(-1);
					var canDeleteButton = document.createElement('button');
					var canDeleteImg = document.createElement('img');
					canDeleteImg.className = 'buttonimg';
					canDeleteImg.src = '/icon-trash.png';
					canDeleteButton.appendChild(canDeleteImg);
					canDeleteButton.appendChild(document.createTextNode('Delete mapping'));
					(function(mappingName) {
						canDeleteButton.addEventListener('click', function() {
							inverter.canMapping('del', mappingName);
							ui.populateExistingCanMappingTable();
						});
					})(name);
					canDeleteCell.appendChild(canDeleteButton);
				}
			}
		});
	},

	/** @brief Populate the 'spot value' drop-down on the 'Add new CAN mapping' form */
	populateSpotValueDropDown: function()
	{
		var select = document.getElementById("add-can-mapping-spot-value-drop-down");
		inverter.getParamList(function(values) {
			for (var name in values) {
				var param = values[name];
				var el = document.createElement("option");
				el.textContent = name;
				el.value = name;
				select.appendChild(el);
			}
		});
	},


	/**
	 * FILES
	 */

    /** @brief populate the list of files table */
	populateFileList: function()
	{
		var filesTable = document.getElementById('filesTable');
		// emtpy the table
		while (filesTable.rows.length > 1) filesTable.deleteRow(1);
		// fetch file list and populate table
		inverter.getFiles(function(files)
		{
			files.sort(function(a, b) {
				return a['name'].toLowerCase().localeCompare(b['name'].toLowerCase());
			});
			for ( var i = 0; i < files.length; i++ )
			{
				var tr = filesTable.insertRow(-1);
				// Arbitrary files uploaded/edited through this tab have no version
				// tracking of their own (unlike the app's static assets), so viewing
				// or downloading one always busts the cache with the current time
				// rather than risk the browser serving a stale copy.
				var cacheBuster = Date.now();
				// filename name
				var fileNameCell = tr.insertCell(-1);
				fileNameCell.innerHTML = "<a href=\"/" + files[i]['name'] + "?t=" + cacheBuster + "\">" + files[i]['name'] + "</a>";
				// download button
				var downloadFileCell = tr.insertCell(-1);
				downloadFileCell.innerHTML = "<a href=\"/" + files[i]['name'] + "?download&t=" + cacheBuster + "\" download=\"" + files[i]['name'] + "\"><button><img class=\"buttonimg\" src=\"/icon-download.png\">Download File</button></a>";
				// delete button -- built via DOM APIs rather than an onclick="" string
				// with the filename spliced in: a filename containing a ' would break
				// out of the JS string literal inside that attribute, and HTML-entity
				// escaping wouldn't fix it (entities decode back to their literal
				// characters before the browser compiles the attribute as JS). Capturing
				// the name in a closure via addEventListener sidesteps the problem
				// entirely instead of trying to escape around it.
				var deleteFileCell = tr.insertCell(-1);
				var deleteFileButton = document.createElement('button');
				var deleteFileImg = document.createElement('img');
				deleteFileImg.className = 'buttonimg';
				deleteFileImg.src = '/icon-trash.png';
				deleteFileButton.appendChild(deleteFileImg);
				deleteFileButton.appendChild(document.createTextNode('Delete File'));
				(function(name) {
					deleteFileButton.addEventListener('click', function() {
						ui.showDeleteFileConfirmationModal(name);
					});
				})(files[i]['name']);
				deleteFileCell.appendChild(deleteFileButton);
			}
		});
	},

	showDeleteFileConfirmationModal: function(filename)
	{
		modal.emptyModal('small');
		// filename is plain text content here (escapeHtml() is correct and
		// sufficient) -- but embedding it directly in the button's onclick=""
		// below would not be safe even escaped, since a ' in the filename
		// breaks out of the JS string literal there before HTML-entity
		// decoding ever comes into play. addEventListener with filename
		// captured by closure below sidesteps that instead of escaping.
		var msg = "<p>Are you sure you want to delete file '" + modal.escapeHtml(filename) + "'?</p>";
		msg += "<div style=\"display:flex\">";
		msg += "<button id=\"confirm-delete-file-btn\"><img class=\"buttonimg\" src=\"/icon-trash.png\">Delete file</button>";
		msg += "<button onclick=\"modal.hideModal('small');\"><img class=\"buttonimg\" src=\"/icon-x-square.png\">Cancel</button>";
		msg += "</div>";
		modal.appendToModal('small', msg);
		document.getElementById('confirm-delete-file-btn').addEventListener('click', function() {
			ui.deleteFile('/' + filename);
		});
		modal.showModal('small');
	},

	deleteFile: function(filename)
	{
		var deleteFileRequest = new XMLHttpRequest();
		var params = {}
		params.f = "/" + filename;
		deleteFileRequest.onload = function()
    	{
    		// re-build file list
    		ui.populateFileList();
    		// hide modal
    		modal.hideModal('small');
    	};

    	deleteFileRequest.onerror = function()
		{
			alert("error");
		};

		deleteFileRequest.open("DELETE", "/edit?f=" + filename, true);
		deleteFileRequest.send();

	},

	/**
	 * WIFI SETTINGS
	 */
}
