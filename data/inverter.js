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


/** @brief this is a little cache to store the current params/spot values. This
 * is here so that different functions can do look-ups without making a full
 * HTTP call to the inverter each time. */

var paramsCache = {

    data: undefined,
    dataById: {},
    failedFetchCount: 0,
    // 'network' (this device never got a response from the ESP at all -- e.g. its
    // WiFi moved to a different network) vs 'stm' (the ESP responded, but couldn't
    // get anything out of the STM). Only meaningful while failedFetchCount > 0.
    lastFailureType: null,
    // Set once the very first successful fetch happens, and never cleared again --
    // distinguishes "still establishing the initial connection" (worth a neutral
    // "Connecting..." grace period) from "was working, now isn't" (not worth
    // equivocating about; see _fetchParamList()'s use of this below).
    hasConnectedOnce: false,

    get: function(name) {
      if ( paramsCache.data !== undefined )
      {
        if ( name in paramsCache.data ) {
          if ( paramsCache.data[name].enums ) {
            if (paramsCache.data[name].enums[paramsCache.data[name].value])
			{
				return paramsCache.data[name].enums[paramsCache.data[name].value];
			}
			else
			{
				var active = [];
				for (var key in paramsCache.data[name].enums)
				{
					if (paramsCache.data[name].value & key)
						active.push(paramsCache.data[name].enums[key]);
				}
				return active.join('|');
			}
          } else {
            return paramsCache.data[name].value;
          }
        }
      }
      return null;
    },

    /** @brief same enum-resolution logic as get() above, but against an
     * arbitrary given value rather than the cached one -- for callers that
     * fetched a fresh number themselves (e.g. ui.acquireFavoritesLive(),
     * via inverter.getValues()'s "get"/"stream" commands, which only ever
     * return raw numbers on the wire, never the enum label -- that mapping
     * only exists in the cached "json" dump's per-param `enums`, so a live
     * numeric update still needs to be resolved through it to show the same
     * text the normal (non-live) table would). Returns rawValue itself,
     * stringified, if this name isn't a cached enum param at all (a plain
     * numeric spot value, or a name paramsCache doesn't know about). */
    resolveEnumLabel: function(name, rawValue) {
      var entry = paramsCache.data && paramsCache.data[name];
      if (!entry || !entry.enums) return String(rawValue);
      if (entry.enums[rawValue] !== undefined) return entry.enums[rawValue];
      var active = [];
      for (var key in entry.enums) {
        if (rawValue & key) active.push(entry.enums[key]);
      }
      return active.length ? active.join('|') : String(rawValue);
    },

    getEntry: function(name) {
      return paramsCache.data[name];
    },

    getData: function() { return paramsCache.data; },

    setData: function(data) {
      paramsCache.data = data;

      for (var key in data) {
        paramsCache.dataById[data[key].id] = data[key];
        paramsCache.dataById[data[key].id]['name'] = key;
      }
    },

    getJson: function() { return JSON.stringify(paramsCache.data); },

    getById: function(id) {
      return paramsCache.dataById[id];
    }
}

var inverter = {

	firmwareVersion: 0,

	// The ESP's HTTP server handles one request at a time (it blocks on the
	// UART round-trip to the STM while servicing each one) -- but every poller
	// (the 2s auto-refresh, favorites-live, plot, the data logger) fires its
	// own independent XMLHttpRequest with no coordination between them. Mode
	// switches like pauseAutoReload() only cancel the *next* scheduled tick;
	// a request already in flight at that moment keeps running regardless,
	// and can end up contending with whatever fast poller just started for
	// the ESP's single-threaded server. That contention is enough to blow
	// past the request's own 5s client-side timeout, which -- for the "json"
	// command specifically -- surfaces as the red "communication problem"
	// banner even though the fast poller is working fine. Queuing every
	// sendCmd() call here, one in flight at a time, removes the contention
	// at its source rather than requiring every caller to individually
	// coordinate with every other possible concurrent caller.
	_requestQueue: [],
	_activeXhr: null,

	// This project's docstrings.js (name + per-option tooltips) is written and
	// verified specifically against stm32-sine/stm32-sine-FOC -- but this same
	// UI is also used against several sibling firmwares from the same author
	// family (Stm32-vcu, stm32-charger, stm32-island, bms-software; see
	// README.md's firmware list) that happen to reuse many of the same param
	// names for *different* things (e.g. stm32-charger's opmode enum is
	// "0=Off,1=Wait,2=Run,3=Exit" -- nothing like stm32-sine's). The per-option
	// enum tooltip already guards against showing a wrong explanation next to a
	// mismatched live label (see docstrings.getEnumHelp()), but the name-level
	// docstring has no equivalent per-entry signal to check against. Starts
	// false (no tooltips) until positively confirmed, rather than defaulting to
	// "probably fine" -- see below.
	isSineFirmwareFamily: false,

	/** @brief send a command to the inverter. Queued rather than fired
	 * immediately -- see _requestQueue's comment above -- so this may not hit
	 * the wire until any earlier-queued command has finished. */
	sendCmd: function(cmd, replyFunc, repeat)
	{
		inverter._requestQueue.push({cmd: cmd, replyFunc: replyFunc, repeat: repeat});
		inverter._pump();
	},

	/** @brief internal to sendCmd() -- dispatches the next queued command, if
	 * none is already in flight. Every dispatch path (success, transport
	 * error/timeout, cancellation) must call this again once it's done so the
	 * queue keeps draining. */
	_pump: function()
	{
		if (inverter._activeXhr || inverter._requestQueue.length === 0) return;

		var next = inverter._requestQueue.shift();
		var xmlhttp = new XMLHttpRequest();
		inverter._activeXhr = xmlhttp;

		// Encoded because cmd can be raw user input (the dashboard command box) --
		// unencoded, a stray &, #, or % would corrupt the query string. The
		// server side decodes it back automatically, so this round-trips fine
		// for the space-containing commands other callers already send (e.g.
		// "set param value").
		var req = "/cmd?cmd=" + encodeURIComponent(next.cmd);

		xmlhttp.onload = function()
		{
			inverter._activeXhr = null;
			// A response arrived at all -- the ESP itself is reachable, so any
			// failure to parse it below is on the ESP<->STM link, not the browser<->ESP one.
			if (next.replyFunc) next.replyFunc(this.responseText, false);
			inverter._pump();
		}

		// Without these, a request that never completes (e.g. board unreachable)
		// leaves the caller's replyFunc uncalled forever, which wedges anything
		// waiting on it (such as ui.refreshInFlight). No response ever arrived here --
		// this is a transport-level failure (e.g. this device is no longer even on
		// the ESP's WiFi network), distinct from the ESP responding but reporting
		// that it can't reach the STM.
		xmlhttp.onerror = function()
		{
			inverter._activeXhr = null;
			if (next.replyFunc) next.replyFunc("", true);
			inverter._pump();
		}
		xmlhttp.ontimeout = xmlhttp.onerror;
		xmlhttp.timeout = 5000;

		if (next.repeat)
			req += "&repeat=" + next.repeat;

		xmlhttp.open("GET", req, true);
		xmlhttp.send();
	},

	/** @brief discard every not-yet-started queued command, and abort whichever
	 * one is currently in flight (if any) -- without invoking its replyFunc, so
	 * a discarded command can't still trip a retry-then-error-bar path (e.g.
	 * _fetchParamList's) for a poll nobody's waiting on anymore. For a caller
	 * (pauseAutoReload) that's about to hand the inverter's undivided attention
	 * to a fast poller -- see _requestQueue's comment for why this needs to
	 * happen immediately rather than just letting the stale request run its
	 * course in the background. */
	cancelPending: function()
	{
		inverter._requestQueue = [];
		if (inverter._activeXhr)
		{
			var xhr = inverter._activeXhr;
			inverter._activeXhr = null;
			xhr.onload = xhr.onerror = xhr.ontimeout = null;
			xhr.abort();
		}
	},

	/** @brief get the params from the inverter */
	getParamList: function(replyFunc, includeHidden)
	{
		var cmd = includeHidden ? "json hidden" : "json";
		inverter._fetchParamList(cmd, false, replyFunc);
	},

	/** @brief internal to getParamList() -- a single dropped poll or stalled
	 * transfer is routine (WiFi jitter, an STM hiccup) and shouldn't be visible
	 * to the user or the render pipeline, so the first failure is retried once,
	 * silently, before it's allowed to affect failedFetchCount/the connecting-
	 * error bar/the caller at all. Only a failure that survives the retry counts. */
	_fetchParamList: function(cmd, isRetry, replyFunc)
	{
		inverter.sendCmd(cmd, function(reply, transportFailed) {
			var params = {};
			var succeeded = false;
			try
			{
				params = JSON.parse(reply);

				for (var name in params)
				{
					var param = params[name];
					param.enums = inverter.parseEnum(param.unit);

					if (name == "version")
					{
						inverter.firmwareVersion = parseFloat(param.value);
						// stm32-sine/FOC's version string is the one place this firmware
						// family self-identifies -- its VERSTR macro always ends in
						// "-sine" or "-foc" (see stm32-sine's include/param_prj.h).
						// Sibling firmwares (stm32-charger, stm32-island, Stm32-vcu) don't
						// use this suffix convention at all, so its absence is a reliable
						// (if one-directional) signal that this isn't stm32-sine.
						var versionString = param.enums ? param.enums[param.value] : null;
						inverter.isSineFirmwareFamily = !!(versionString && /-(sine|foc)$/.test(versionString));
					}
				}
				succeeded = true;
			}
			catch(ex)
			{
				// Otherwise a failed parse just disappears -- no way to tell a
				// truncation from dropped bytes from garbage without this. Logged for
				// both the initial attempt and its retry, since either one failing (or
				// both) is itself informative about whether this is a one-off blip or
				// something more persistent.
				console.error(
					'[inverter] ' + cmd + ' ' + (isRetry ? '(retry)' : '(first attempt)') +
					' failed to parse as JSON.' +
					' transportFailed=' + transportFailed +
					' replyLength=' + (reply ? reply.length : 0) +
					' parseError=' + ex.message
				);
				console.error('[inverter] raw reply was:', reply);
			}

			if (!succeeded && !isRetry)
			{
				inverter._fetchParamList(cmd, true, replyFunc);
				return;
			}

			// One shared decision instead of independent checks -- these must stay
			// mutually exclusive, or a failure can show a bar and then immediately
			// hide it again in the same tick (visible as a flash).
			if ( succeeded )
			{
				paramsCache.failedFetchCount = 0;
				paramsCache.lastFailureType = null;
				paramsCache.hasConnectedOnce = true;
				ui.hideCommunicationErrorBar();
			}
			else
			{
				paramsCache.failedFetchCount += 1;
				// An empty/unparseable body with no transport error means the ESP itself
				// answered fine -- the STM just didn't (see handleCommand() in the .ino,
				// which still sends a 200 with an empty body when the STM doesn't reply).
				paramsCache.lastFailureType = transportFailed ? 'network' : 'stm';

				// "Connecting..." is only meaningful while establishing the very first
				// connection -- a neutral grace period covering normal boot-up settling,
				// not yet a confirmed problem (hence still waiting for a second strike
				// below). Once we've connected at least once, we already know the link
				// works, so any failure after that is worth flagging immediately rather
				// than cycling through "Connecting..." first -- that just reads as
				// flickering between states instead of one steady "something's wrong"
				// signal while retries keep happening quietly underneath.
				if ( paramsCache.hasConnectedOnce || paramsCache.failedFetchCount >= 2 )
				{
					ui.showCommunicationErrorBar(paramsCache.lastFailureType);
				}
				else
				{
					ui.showConnectingBar();
				}
			}

			// Only replace the cache on success -- overwriting it with {} on a
			// failure wiped out every previously-known value, which in turn made
			// every table on screen render as empty. Stale-but-real data beats
			// momentarily blanking everything.
			if (succeeded) paramsCache.setData(params);
			if (replyFunc) replyFunc(params, succeeded);
		});
	},

	getValues: function(items, repeat, replyFunc, isRetry)
	{
		var process = function(reply)
		{
			var expr = /(\-{0,1}[0-9]+\.[0-9]*)/mg;
			var signalIdx = 0;
			var values = {};

			for (var res = expr.exec(reply); res; res = expr.exec(reply))
			{
				var val = parseFloat(res[1]);

				if (!values[items[signalIdx]])
					values[items[signalIdx]] = new Array()
				values[items[signalIdx]].push(val);
				signalIdx = (signalIdx + 1) % items.length;
			}

			// A dropped/stalled stream request otherwise still lands here with an
			// empty (or partial) reply -- silently missing values[] entries entirely
			// rather than an explicit error. Callers (e.g. plot.js's acquire loop)
			// have no way to tell that apart from "the STM genuinely has nothing for
			// this item," so a single blip would visibly desync a chart (its time
			// axis still advances for this batch, but with no matching data point).
			// Retry once, silently, before handing back anything incomplete.
			var succeeded = Object.keys(values).length === items.length;
			if (!succeeded)
			{
				// Same visibility gap as _fetchParamList() -- otherwise there's no way
				// to tell which items came back short, or whether the reply was empty,
				// truncated, or just garbled.
				console.error(
					'[inverter] getValues ' + (isRetry ? '(retry)' : '(first attempt)') +
					' expected ' + items.length + ' item(s) [' + items.join(',') + ']' +
					' but got ' + Object.keys(values).length + ' [' + Object.keys(values).join(',') + ']' +
					' replyLength=' + (reply ? reply.length : 0)
				);
				console.error('[inverter] raw reply was:', reply);

				if (!isRetry)
				{
					inverter.getValues(items, repeat, replyFunc, true);
					return;
				}
			}

			replyFunc(values);
		};

		if (inverter.firmwareVersion < 3.53 || items.length > 10)
			inverter.sendCmd("get " + items.join(','), process, repeat);
		else
			inverter.sendCmd("stream " + repeat + " " + items.join(','), process);
	},


	/** @brief given the 'unit' string provided by the inverter api, parse out
	 * the key value pairs and return them in an array.
	 * @param unit, e.g. "0=None, 1=UdcLow, 2=UdcHigh, 4=UdcBelowUdcSw"
	 * Example return : ['None', 'UdcLow', 'UdcHigh',,'udcBelowUdcSw']. Note,
	 * the extra comma is intentional. The position in the array is determined
	 * by the index on the left hand side of the equals in the 'unit' string.
	 */
	parseEnum: function(unit)
	{
		// Was two alternatives ("N=Name" pairs, or a bare "Name" token with no
		// index) -- but only res[1]/res[2] (the first alternative's groups) were
		// ever read below, so a bare-token match silently set enums[undefined] =
		// undefined instead of doing anything useful. Removed rather than wired
		// up, since the docstring/example format above is exclusively "N=Name"
		// pairs and there's no documented intent for what a bare token would even
		// mean here. Also widened the index to accept decimals (was integer-only),
		// matching how negative/decimal param indices are actually reported.
		var expr = /(\-{0,1}[0-9\.]+)=([a-zA-Z0-9_\-\.]+)[,\s]{0,2}/g;
		var enums = new Array();
		var res = expr.exec(unit);

		if (res)
		{
			do
			{
				enums[res[1]] = res[2];
			} while (res = expr.exec(unit))
			//console.log('enums : ' + enums);
			return enums;
		}
		return false;
	},

	/** @brief helper function, from a list of parameters send parameter with given index to inverter
	 * @param params map of parameters (name -> value)
	 * @param index numerical index which parameter to set */
	setParam: function(params, index)
	{
		var keys = Object.keys(params);

		if (index < keys.length)
		{
			var key = keys[index];
			modal.appendToModal('large', "Setting " + modal.escapeHtml(key) + " to " + modal.escapeHtml(params[key]) + "<br>");
			inverter.sendCmd("set " + key + " " + params[key], function(reply) {
				modal.appendToModal('large', modal.escapeHtml(reply) + "<br>");
				// auto-scroll text in modal as it is added
				modal.largeModalScrollToBottom();
				inverter.setParam(params, index + 1);
			});
		}
	},

    /** @brief Add/Delete a CAN mapping
     * @param direction, tx, rx, or del
     * @param name, spot value name
     * @param id, canid of message
     * @param pos, offset within frame
     * @param bits, length of field
     * @param gain, multiplier
     */
	canMapping: function(direction, name, id, pos, bits, gain)
	{
		var cmd = "can " + direction + " " + name + " " + id + " " + pos + " " + bits + " " + gain;
		inverter.sendCmd(cmd);
	},

    /** @brief get a list of files in the spiffs filesystem on the esp32 */
	getFiles: function(replyFunc)
	{
		var filesRequest = new XMLHttpRequest();
		filesRequest.onload = function()
		{
			var filesJson = JSON.parse(this.responseText);
			replyFunc(filesJson);
		}
		filesRequest.onerror = function()
		{
			alert("error");
		}
		filesRequest.open("GET", "/list", true);
		filesRequest.send();
	}


};
