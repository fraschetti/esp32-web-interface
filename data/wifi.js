var wifi = {

	/** @brief submit either the AP or Station wifi settings form via XHR. Changing
	 * the access point's SSID/password disconnects every currently-associated
	 * station -- including this one -- so that path doesn't wait on the request's
	 * own response (which may never arrive over a link that's about to go down):
	 * it shows a "restarting, hang on" notice unconditionally and reloads the
	 * page itself after a countdown, once the AP (and this browser, once
	 * reconnected) should be back. */
	wifiStationForm: function(formId)
	{
		var form = document.getElementById(formId);
		var apPasswordField = form.querySelector('input[name="apPW"]');
		var isApForm = !!apPasswordField;

		if (isApForm) {
			if (apPasswordField.value.length > 0 && apPasswordField.value.length < 8) {
				var proceedShort = confirm('This password is shorter than the 8 characters WPA2 requires. Some devices may be unable to connect, or the access point may end up open/unsecured. Continue anyway?');
				if (!proceedShort) return;
			}
			// Changing the access point's SSID/password immediately disconnects every
			// device currently associated with it -- including whichever one is about
			// to submit this form -- so warn before doing something irreversible from
			// the user's point of view (they lose their only route back to the board
			// until they manually reconnect to the new network).
			var proceedAp = confirm('This will change the access point\'s network name/password and disconnect you immediately. You\'ll need to reconnect to the new network to reach the inverter again. Continue?');
			if (!proceedAp) return;
		}

		var fd = new FormData(form);
		var xmlhttp = new XMLHttpRequest();
		xmlhttp.open("POST", "wifi");
		xmlhttp.send(fd);

		if (isApForm) {
			wifi.showApRestartNotice();
		} else {
			xmlhttp.onload = function() {
				modal.emptyModal('small');
				modal.appendToModal('small', '<p>Station WiFi settings updated.</p>');
				modal.showModal('small');
				setTimeout(function() { modal.hideModal('small'); }, 2000);
			};
		}
	},

	/** @brief Show a "the board is restarting its radio" notice with a live
	 * countdown, then reload the page so it reconnects fresh once the AP
	 * (possibly under a new name/password) is back up. */
	showApRestartNotice: function()
	{
		var secondsLeft = 10;

		modal.emptyModal('small');
		modal.appendToModal('small',
			'<p>Applying access point settings… the board is restarting its WiFi radio.</p>' +
			'<p>If you changed the network name or password, reconnect to the new network now.</p>' +
			'<p>This page will refresh automatically in <span id="wifi-restart-countdown">' + secondsLeft + '</span> seconds.</p>'
		);
		modal.showModal('small');

		var countdownEl = document.getElementById('wifi-restart-countdown');
		var interval = setInterval(function() {
			secondsLeft--;
			if (secondsLeft <= 0) {
				clearInterval(interval);
				window.location.href = '/';
				return;
			}
			if (countdownEl) countdownEl.textContent = secondsLeft;
		}, 1000);
	},

	/** @brief Toggle a password field between masked and plain text, keeping the
	 * toggle link's own label in sync with what it would do next. */
	togglePasswordVisibility: function(inputId)
	{
		var input = document.getElementById(inputId);
		var toggleLink = document.getElementById(inputId + '-toggle');
		var isMasked = input.type === 'password';
		input.type = isMasked ? 'text' : 'password';
		toggleLink.textContent = isMasked ? 'Hide' : 'Show';
	},

	populateWiFiTab: function()
	{
		var wifiFetchRequest = new XMLHttpRequest();
		wifiFetchRequest.onload = function()
		{
			var current = JSON.parse(this.responseText);
			document.getElementById("apSSID").value = current.apSSID;
			document.getElementById("staSSID").value = current.staSSID;
			document.getElementById("staIP").textContent = current.staIP;
		}
		wifiFetchRequest.open("GET", "/wifi");
		wifiFetchRequest.send();
	},

}
