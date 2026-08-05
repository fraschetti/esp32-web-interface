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

/* Re-synced 2026-08-03 against jsphuebner/stm32-sine's include/param_prj.h
 * (the firmware this project targets -- see README.md), which was at v5.41
 * as of this sync. The previous version of this file dated to somewhere
 * around 2020-2022 and had drifted significantly: several named params no
 * longer exist (renamed or removed upstream), several enums had gained new
 * options that weren't reflected here, and a couple of entries described a
 * "brkpedalramp" param that -- as far as the project's git history goes --
 * never actually existed under that name (its text has been migrated to
 * regenramp, which appears to be what it was actually describing).
 *
 * Enum options are intentionally NOT spelled out in the prose below anymore
 * -- that's what silently went stale last time (e.g. canspeed's index 0
 * meant "250k" until firmware v5.25 (2023) inserted "125k" ahead of it,
 * quietly shifting every other option down). Per-option meaning now lives
 * in enumHelp below and shows up as a hover tooltip on each dropdown/
 * checkbox option instead, so a firmware update that adds/reorders options
 * only needs a new enumHelp entry, not a rewritten paragraph.
 *
 * This project talks to whatever firmware happens to be flashed, old or
 * new -- it doesn't require the latest version (see e.g. the .ino's
 * fastuart handling), so this file has to stay usable against older
 * firmware too, not just v5.41:
 *
 *  - Renamed params (same underlying value, just an old name): both the old
 *    and new key are listed below, pointing at compatible text, so whichever
 *    name the connected firmware actually reports still gets a docstring.
 *    E.g. the whole regen block was renamed in stm32-sine commit 898eb09
 *    (brknompedal -> brakeregen etc, same param ids); curkp became iqkp
 *    when idkp split off as a separate D-axis gain (v5.26); dir became
 *    seldir (v un-numbered, adjacent to introducing rotordir).
 *
 *  - Enums whose OPTION MEANING changed at a given firmware version, not
 *    just gained new options (cruisemode's index 0 meant "Button" before
 *    v5.29, "Off" after -- a real behavior change, not just a rename): the
 *    dropdown/checkbox *label* itself is always safe regardless of version,
 *    since it's parsed live from whatever the connected firmware reports --
 *    we never hardcode it. The risk is only in enumHelp's supplementary
 *    tooltip text, which was written against v5.41's current meanings. To
 *    avoid showing a confidently-wrong explanation next to a correctly
 *    labeled option on older firmware, each enumHelp entry also records the
 *    label it was written against; getEnumHelp() only returns the tooltip
 *    if the live label still matches, and silently returns nothing
 *    otherwise -- so an older/newer firmware with a different meaning at
 *    that index just loses the extra hover context for that one option, it
 *    never shows a wrong one.
 *
 *  - Deliberately NOT using inverter.firmwareVersion to gate any of this,
 *    even though it exists and is used elsewhere (inverter.js's getValues):
 *    stm32-sine hardcodes the wire value of the "version" field to a
 *    constant 4 for backward compatibility (see stm32_sine.cpp:
 *    "Param::SetInt(Param::version, 4); //backward compatibility") -- the
 *    real version string only exists inside that field's *enum label*, not
 *    its value, so parseFloat(param.value) on it is always 4, never the
 *    actual version. Version-number gating isn't reliable here without
 *    first fixing that parsing (a separate, pre-existing issue, not
 *    touched by this file). */

var docstrings = {
    data: {

        /* ===== spot values (read-only) ===== */
        version: "Firmware version.",
        hwver: "Hardware board revision.",
        opmode: "Current operating mode of the inverter.",
        lasterr: "Last error message.",
        status: "Bitmask of currently active status/fault conditions.",
        udc: "Voltage on the DC side of the inverter, a.k.a. battery voltage.",
        idc: "Current passing through the DC side of the inverter (calculated).",
        il1: "Current passing through the first current sensor on the AC side.",
        il2: "Current passing through the second current sensor on the AC side.",
        fstat: "Stator frequency.",
        speed: "The speed (rpm) of the motor.",
        cruisespeed: "Speed setpoint currently held by cruise control.",
        turns: "Number of turns the motor has completed since startup.",
        amp: "Sine amplitude, 37813=max.",
        angle: "Motor rotor angle, 0-360°. When using the SINE software, the slip is added to the rotor position.",
        pot: "Pot value, 4095=max.",
        pot2: "Regen pot value, 4095=max.",
        regenpreset: "Regen strength preset selected via pot2, when potmode uses pot2 as a fixed regen-level selector rather than a second throttle channel.",
        potnom: "Scaled pot value, 0=no acceleration.",
        seldir: "Direction selected by the operator (forward/reverse input), before dirmode's safety interlock (e.g. dirchrpm) is applied.",
        rotordir: "Direction the rotor is actually being commanded to spin, after dirmode's safety interlock is applied -- can briefly differ from seldir during a direction change.",
        dir: "Direction selected by the operator (forward/reverse input). Older firmware name -- newer firmware reports this same value as seldir, and also separately reports rotordir.",
        tmphs: "Inverter heatsink temperature.",
        tmpm: "Motor temperature.",
        uaux: "Auxiliary voltage (i.e. 12V system). Measured on pin 11 (mprot).",
        pwmio: "Raw state of PWM outputs at power up.",
        canio: "Bitmask of digital IO states received via CAN.",
        din_cruise: "Cruise Control. This pin activates the cruise control with the current speed. Pressing again updates the speed set point.",
        din_start: "State of digital input \"start\". This pin starts inverter operation.",
        din_brake: "State of digital input \"brake\". This pin sets maximum regen torque (offthrotregen). Cruise control is disabled.",
        din_mprot: "State of digital input \"motor protection switch\". Shuts down the inverter when = 0.",
        din_forward: "Direction forward.",
        din_reverse: "Direction backward.",
        din_emcystop: "State of digital input \"emergency stop\". Shuts down the inverter when = 0.",
        din_ocur: "Over current detected.",
        din_desat: "Desaturation fault detected on an IGBT/MOSFET driver.",
        din_bms: "BMS over voltage/under voltage.",
        dout_brake: "State of the brake light digital output -- see brklightout.",
        uptime: "Time since the inverter last booted, in 10ms ticks.",
        cpuload: "CPU load for everything except communication.",

        /* spot values -- sine firmware only */
        ilmax: "Peak AC current -- the larger of the two current sensor readings.",
        uac: "AC output voltage (calculated).",
        il1rms: "RMS current on the first current sensor.",
        il2rms: "RMS current on the second current sensor.",
        boostcalc: "Actual boost value being applied, after scaling boost by the actual DC voltage (see udcnom).",
        fweakcalc: "Actual field-weakening frequency being applied, after scaling fweak by the actual DC voltage (see udcnom).",

        /* spot values -- FOC firmware only */
        id: "D-axis (flux-producing) current, measured.",
        iq: "Q-axis (torque-producing) current, measured.",
        ifw: "Field-weakening current command (D-axis current setpoint).",
        ud: "D-axis voltage command output by the current controller.",
        uq: "Q-axis voltage command output by the current controller.",
        uexc: "Exciter voltage command -- separately-excited/wound-rotor motors only.",
        anticog: "Current cogging-torque compensation output value.",

        /* ===== Motor ===== */
        polepairs: "Pole pairs of motor (e.g. 4-pole motor: 2 pole pairs).",
        respolepairs: "Pole pairs of resolver (normally same as polepairs of motor, but sometimes 1).",
        sincosofs: "Zero offset of the sin/cos resolver-to-digital signal, in ADC digits. Only relevant when encmode is set to SinCos.",
        encmode: "Position/speed feedback sensor connected to the board.",
        fmax: "At this frequency, rev limiting kicks in.",
        numimp: "Pulse encoder pulses per turn.",
        dirchrpm: "Motor speed below which a direction change is allowed.",
        dirmode: "How the forward/reverse direction inputs are interpreted.",
        snsm: "Motor temperature sensor model.",

        /* Motor -- sine firmware only */
        boost: "0 Hz boost, in digits. 1000 digits ~ 2.5%.",
        fweak: "Frequency where V/Hz reaches its peak.",
        fweakstrt: "Frequency at which field weakening begins to ramp in, below fweak.",
        fconst: "Frequency where slip frequency is derated to form a constant power region. Only has an effect when < fweak.",
        udcnom: "Nominal voltage for fweak and boost. fweak and boost are scaled to the actual DC voltage. 0=don't scale.",
        fslipmin: "Slip frequency at minimum throttle.",
        fslipmax: "Slip frequency at maximum throttle.",
        fslipconstmax: "Slip frequency at maximum throttle and fconst.",

        /* Motor -- FOC firmware only */
        iqkp: "Q-axis (torque-producing) current controller proportional gain. See idkp for the D-axis equivalent -- these used to be a single shared \"curkp\" gain before the two axes could be tuned independently (v5.26).",
        idkp: "D-axis (flux-producing) current controller proportional gain, tuned independently from iqkp.",
        curkp: "Current controller proportional gain, shared by both the D- and Q-axis controllers. Older firmware name (pre-v5.26) -- newer firmware calls this iqkp and tunes the D-axis separately via idkp.",
        curki: "Current controller integral gain, shared by both the D- and Q-axis controllers.",
        exckp: "Exciter (field) current controller proportional gain -- separately-excited/wound-rotor motors only.",
        cogkp: "Cogging-torque compensation feed-forward gain. Raise to counteract torque ripple from stator slotting; 0 disables compensation.",
        cogph: "Phase offset applied to the cogging-torque compensation waveform.",
        cogmax: "Maximum magnitude (cap) of the cogging-torque compensation signal.",
        vlimflt: "IIR filter time constant used when limiting output voltage/calculating field weakening. Raise if field weakening hunts/oscillates.",
        vlimmargin: "Margin kept below the maximum output voltage before the field-weakening/current limiter engages. Renamed from fwmargin when the old fwkp/fwki PI-controller gains were replaced by this filter+margin approach (v5.23).",
        fwmargin: "Margin kept below the maximum output voltage before the field-weakening controller engages. Older firmware name -- newer firmware calls this vlimmargin.",
        fwcurmax: "Maximum (most negative) field-weakening current allowed on the D-axis.",
        excurmax: "Maximum exciter current -- separately-excited/wound-rotor motors only.",
        fwkp: "Field-weakening controller proportional gain. Removed in v5.23 and replaced by the vlimflt/vlimmargin filter-based approach -- present here only for firmware older than that.",
        fwki: "Field-weakening controller integral gain. Removed in v5.23 along with fwkp; no direct successor -- present here only for firmware older than that.",
        syncofs: "Phase shift of sine wave after receiving the index pulse.",
        lqminusld: "Difference between Q-axis and D-axis inductance (saliency), used for maximum-torque-per-amp calculations. Set to the motor's actual Lq-Ld if known, otherwise start low and raise gradually while checking acceleration.",
        fluxlinkage: "Permanent-magnet flux linkage of the motor, used in the torque/voltage model. Usually left at default; only change if you know the motor's actual value.",
        syncadv: "Shifts syncofs upwards/downwards with frequency.",

        /* ===== Inverter ===== */
        pwmfrq: "PWM switching frequency. Needs a PWM restart to take effect.",
        pwmpol: "PWM output polarity. DO NOT PLAY WITH THIS! Needs PWM restart.",
        deadtime: "Deadtime between highside and lowside pulse, in timer ticks. Not always linear -- consult the STM32 timer manual for an exact ns conversion. Needs PWM restart.",
        ocurlim: "Hardware over current limit. RMS current times sqrt(2) plus some slack. Set negative if il1gain and il2gain are negative.",
        il1gain: "Digits per A of current sensor L1.",
        il2gain: "Digits per A of current sensor L2.",
        udcgain: "Digits per V of DC link.",
        udcofs: "DC link 0V offset.",
        udclim: "High voltage at which the PWM is shut down.",
        snshs: "Heatsink temperature sensor model.",
        pinswap: "Swap pins (FOC software only). Multiple options can be combined -- toggle any of the checkboxes below.",

        /* Inverter -- FOC firmware only */
        modmax: "Maximum PWM modulation index allowed before the voltage limiter/field weakening intervenes -- effectively caps how much of the DC bus voltage can be used.",

        /* ===== Derating ===== */
        bmslimhigh: "Positive throttle limit applied on a BMS under-voltage signal.",
        bmslimlow: "Regen limit applied on a BMS over-voltage signal.",
        udcmin: "Minimum battery voltage.",
        udcmax: "Maximum battery voltage.",
        idcmax: "Maximum DC input current.",
        idcmin: "Maximum DC output current (regen).",
        idckp: "DC current limiter controller proportional gain.",
        idcflt: "Filter time constant for the DC current limiter.",
        tmphsmax: "Heatsink temperature at which power is fully derated to zero.",
        tmpmmax: "Motor temperature at which power is fully derated to zero.",
        throtmax: "Throttle limit.",
        throtmin: "Throttle regen limit.",
        accelmax: "Maximum allowed acceleration (speed change per 10ms) -- torque is limited to avoid exceeding this rate.",
        accelflt: "Filter time constant for the acceleration limiter.",

        /* Derating -- sine firmware only */
        iacmax: "Maximum peak AC current.",
        ifltrise: "Controls how quickly slip and amplitude recover after an over current event. The greater the value, the slower.",
        ifltfall: "Controls how quickly slip and amplitude are reduced on over current. The greater the value, the slower.",

        /* ===== Charger ===== */
        chargemode: "Charger operating mode.",
        chargecur: "Charge current setpoint. Boost mode: charger INPUT current. Buck mode: charger output current.",
        chargekp: "Charge controller proportional gain. Lower if you have oscillation, raise if the current set point isn't met.",
        chargeki: "Charge controller integral gain.",
        chargeflt: "Charge current filtering. Raise if you have oscillations.",
        chargepwmin: "Minimum charger PWM duty cycle -- keeps the converter from operating below this even at low charge current, for topologies that need a minimum duty cycle to keep switching (e.g. synchronous converters like the Prius charger).",
        chargepwmax: "Charge mode duty cycle limit. Especially in boost mode, this makes sure you don't overvolt your IGBTs if there's no battery connected.",

        /* ===== Throttle ===== */
        potmin: "Value of \"pot\" when the throttle isn't pressed at all.",
        potmax: "Value of \"pot\" when the throttle is pushed all the way in.",
        pot2min: "Value of \"pot2\" when the regen pot is in the 0 position.",
        pot2max: "Value of \"pot2\" when the regen pot is in the full-on position.",
        potmode: "How pot/pot2 are used to derive throttle and regen.",
        potlinearity: "Corrects a non-linear throttle pot response. 100=linear (no correction).",
        throtramp: "Max positive throttle slew rate.",
        throtramprpm: "No throttle ramping above this speed.",

        /* Throttle -- sine firmware only */
        ampmin: "Minimum relative sine amplitude (sine software only).",
        slipstart: "% positive throttle travel at which slip is increased (sine software only).",
        sinecurve: "How amplitude and slip are ramped together as throttle increases.",
        throtfilter: "Filter time constant applied to the throttle input.",

        /* Throttle -- FOC firmware only */
        throtcur: "Motor current per % of throttle travel (FOC software only).",

        /* ===== Regen =====
         * Renamed wholesale from an older brake-pedal-centric naming scheme
         * (brknompedal/brknom/brkmax/brkrampstr/brkout) to the current
         * travel/preset-based one in stm32-sine commit 898eb09 (2022-03-07),
         * same parameter ids throughout -- a pure rename, not a behavior
         * change. */
        brakeregen: "Regen torque applied when the brake pedal is fully pressed.",
        regenramp: "Ramp rate for regen torque engaging (%/10ms). E.g. with brakeregen at -60% and regenramp at 1, it takes about 400ms to reach -60% brake force.",
        regentravel: "Percentage of off-throttle pedal travel allocated to ramping in regen before reaching zero torque.",
        offthrotregen: "Regen torque applied at full foot-off throttle (0% pedal, before the brake pedal is involved).",
        cruiseregen: "Regen torque applied when cruise control disengages.",
        regenrampstr: "Below this motor frequency (speed), regen torque is ramped down linearly to zero -- avoids a jerky stop.",
        maxregentravelhz: "Motor frequency (speed) at which regentravel's regen ramp reaches full effect. Below this, the effective regen ramp scales down linearly with speed, for a gentler regen near a stop. 0 disables this speed-scaling -- regentravel is then applied as a fixed value.",
        brklightout: "Regen/brake torque threshold above which the brake light output (dout_brake) activates.",

        /* Older firmware names for the params directly above (same ids,
         * pure renames from stm32-sine commit 898eb09, 2022-03-07). */
        brknompedal: "Regen torque applied when the brake pedal is fully pressed. Older firmware name -- newer firmware calls this brakeregen.",
        brknom: "Percentage of off-throttle pedal travel allocated to ramping in regen before reaching zero torque. Older firmware name -- newer firmware calls this regentravel.",
        brkmax: "Regen torque applied at full foot-off throttle (0% pedal, before the brake pedal is involved). Older firmware name -- newer firmware calls this offthrotregen.",
        brkcruise: "Regen torque applied when cruise control disengages. Older firmware name -- newer firmware calls this cruiseregen.",
        brkrampstr: "Below this motor frequency (speed), regen torque is ramped down linearly to zero -- avoids a jerky stop. Older firmware name -- newer firmware calls this regenrampstr.",
        brkout: "Regen/brake torque threshold above which the brake light output activates. Older firmware name -- newer firmware calls this brklightout.",

        /* ===== Automation / Contactor Control / Aux PWM / Communication ===== */
        idlespeed: "Motor idle speed. Set to -100 to disable the idle function. When the idle speed controller is enabled, the brake pedal must be pressed on start.",
        idlethrotlim: "Throttle limit of the idle speed controller.",
        idlemode: "When the idle speed controller is allowed to run.",
        holdkp: "Proportional gain for the hill-hold controller (holds the vehicle stationary on a slope without rolling back).",
        speedkp: "Speed controller gain (cruise and idle speed). Decrease if speed oscillates, increase for faster load regulation.",
        speedflt: "Filter before the cruise/idle speed controller.",
        cruisemode: "How cruise control is engaged and disengaged.",
        cruisethrotlim: "Maximum throttle position cruise control is allowed to command.",
        udcsw: "Voltage at which the DC contactor is allowed to close.",
        udcswbuck: "Voltage at which the DC contactor is allowed to close in buck charge mode.",
        tripmode: "What to do with relays/contactors on a shutdown event.",
        bootprec: "Keep the precharge output engaged while the bootloader runs (e.g. during a firmware update), so the precharge relay doesn't drop out.",
        outmode: "Which function the shared auxiliary output pin performs -- some hardware revisions only have one spare pin for both the DC contactor/precharge switch and the cooling fan, so this picks which one it's wired to.",
        fanthresh: "Heatsink temperature above which the cooling fan output turns on.",
        pwmfunc: "What quantity the auxiliary PWM output represents.",
        pwmgain: "Gain of the auxiliary PWM output.",
        pwmofs: "Offset of the auxiliary PWM output, 4096=full on.",
        canspeed: "Baud rate of the CAN interface.",
        canperiod: "How often configured CAN messages are transmitted.",
        nodeid: "This device's CAN node ID, used by some CAN protocols/tools to address it.",
        controlid: "CAN ID this device listens on for throttle/control commands (when potmode is set to a CAN-based mode).",
        controlcheck: "Integrity check applied to incoming CAN control messages.",

        /* ===== Testing (bench-test aids, not for normal driving) ===== */
        manualstart: "Test mode: start the inverter without the normal start sequence/digital inputs. For bench testing only.",
        fslipspnt: "Slip setpoint in manual test mode. Written by the software during normal operation.",
        ampnom: "Nominal amplitude in manual test mode. Written by the software during normal operation.",
        manualiq: "Test mode: manually commanded Q-axis (torque) current, bypassing the throttle. For bench testing only.",
        manualid: "Test mode: manually commanded D-axis (flux) current, bypassing the throttle. For bench testing only.",
    },

    /* Per-option context for enum/bitmask params -- shown as a hover tooltip
     * on the individual dropdown option or checkbox, so option-level meaning
     * survives firmware updates that add/reorder options without anyone
     * having to notice and rewrite a paragraph (see the note at the top of
     * this file for how that went wrong last time with canspeed/cruisemode). */
    /* Each entry is [label, help] -- label is the option text this help was
     * written against (from stm32-sine v5.41). getEnumHelp() only surfaces
     * the help text if the connected firmware's live label still matches;
     * see the file-level comment above for why (older/newer firmware can
     * define a given index differently, and we'd rather say nothing than
     * confidently say the wrong thing). */
    enumHelp: {

        opmode: {
            0: ["Off", "Inverter is off."],
            1: ["Run", "Normal run mode."],
            2: ["ManualRun", "Manually run without throttle/start interlocks -- for bench testing."],
            3: ["Boost", "DC/DC boost converter mode."],
            4: ["Buck", "DC/DC buck converter mode."],
            5: ["Sine", "Sine wave generator mode."],
            6: ["AcHeat", "AC heating: drives the motor windings with a non-torque-producing (2-phase sine) current to generate resistive heat for battery/cabin heating without spinning the motor."]
        },

        encmode: {
            0: ["Single", "Single-channel encoder (speed only, no direction)."],
            1: ["AB", "Quadrature (AB) encoder."],
            2: ["ABZ", "Quadrature encoder with index/Z pulse."],
            3: ["SPI", "SPI-connected encoder."],
            4: ["Resolver", "Resolver."],
            5: ["SinCos", "Sin/cos analog encoder chip."]
        },

        dirmode: {
            0: ["Button", "Momentary button -- pressing forward/reverse selects that direction."],
            1: ["Switch", "Maintained switch -- forward or reverse signal must stay high to hold that direction."],
            2: ["ButtonReversed", "Same as Button, but forward/reverse pins swapped."],
            3: ["SwitchReversed", "Same as Switch, but forward/reverse pins swapped."],
            4: ["DefaultForward", "Defaults to forward unless the reverse input is high -- no forward pin needed."]
        },

        idlemode: {
            0: ["Always", "Idle speed controller always runs."],
            1: ["NoBrake", "Runs only while the brake pedal is released."],
            2: ["Cruise", "Runs only while cruise control is engaged."],
            3: ["Off", "Idle speed controller disabled."],
            4: ["HillHold", "Hill-hold: only engages to prevent rollback, not as a general idle governor."]
        },

        /* cruisemode is the clearest example of why these are label-checked:
         * 0 meant "Button" before stm32-sine v5.29 (2023-07-05, removed
         * because it could only be disengaged with the brake pedal), and
         * means "Off" from v5.29 on -- genuinely different behavior at the
         * same index, not just a naming change. */
        cruisemode: {
            0: ["Off", "Cruise control disabled."],
            1: ["Switch", "Engage/disengage via a maintained switch input."],
            2: ["CAN", "Controlled via a CAN message."],
            3: ["ThrottlePot", "Set from the throttle pot position when engaged."],
            4: ["Limiter", "Acts as a speed limiter rather than a fixed setpoint."]
        },

        potmode: {
            0: ["SingleRegen", "Pot1 is throttle, pot2 selects a fixed regen level (see regenpreset)."],
            1: ["DualChannel", "Pot2 is a second, independent throttle channel (redundancy check against pot1)."],
            2: ["CAN", "Throttle is set via CAN instead of either pot."],
            3: ["CANDual", "Like DualChannel, but the second channel is read over CAN."],
            4: ["BiDir", "Pot2 can command regen and forward torque (bidirectional)."],
            6: ["CANBiDir", "Bidirectional mode with the second channel read over CAN."]
        },

        tripmode: {
            0: ["AllOff", "All contactors/relays open on trip."],
            1: ["DcSwOn", "Keep the DC contactor closed on trip."],
            2: ["PrechargeOn", "Keep the precharge relay closed on trip."],
            3: ["AutoResume", "Automatically resume/reclose after the fault clears."]
        },

        outmode: {
            0: ["DcSw", "Pin drives the DC contactor/precharge switch."],
            1: ["TmpmThresh", "Pin drives the cooling fan, switching on above fanthresh based on motor temperature."],
            2: ["TmphsThresh", "Pin drives the cooling fan, switching on above fanthresh based on heatsink temperature."]
        },

        pwmfunc: {
            0: ["tmpm", "Output proportional to motor temperature."],
            1: ["tmphs", "Output proportional to heatsink temperature."],
            2: ["speed", "Output proportional to motor speed."],
            3: ["exciter", "Output proportional to exciter current (wound-rotor motors)."]
        },

        sinecurve: {
            0: ["VoltageSlip", "Ramp voltage (amplitude) first, then slip, as throttle increases."],
            1: ["Simultaneous", "Ramp voltage and slip together."]
        },

        chargemode: {
            0: ["Off", "Charging disabled."],
            3: ["Boost", "Boost-converter charging."],
            4: ["Buck", "Buck-converter charging."]
        },

        /* canspeed is the other confirmed case: 0 meant "250k" before
         * stm32-sine v5.25 (2023-02-15, "Corrected canspeed enum"), which
         * inserted "125k" ahead of it and shifted every other option down
         * one index. */
        canspeed: {
            0: ["125k", "125 kbit/s."],
            1: ["250k", "250 kbit/s."],
            2: ["500k", "500 kbit/s."],
            3: ["800k", "800 kbit/s."],
            4: ["1M", "1 Mbit/s."]
        },

        canperiod: {
            0: ["100ms", "Send configured CAN messages every 100ms."],
            1: ["10ms", "Send configured CAN messages every 10ms."]
        },

        controlcheck: {
            0: ["CounterOnly", "Only a rolling message counter is checked."],
            1: ["StmCrc8", "An STM CRC8 checksum is checked."]
        },

        snshs: {
            0: ["JCurve", "JCurve-type thermistor."],
            1: ["Semikron", "Semikron module built-in sensor."],
            2: ["MBB600", "MBB600 module built-in sensor."],
            3: ["KTY81", "KTY81 sensor."],
            4: ["PT1000", "PT1000 sensor."],
            5: ["NTCK45_2k2", "NTC, 4.5k @ 25°C, 2k2 pull-up."],
            6: ["Leaf", "Nissan Leaf inverter built-in sensor."],
            7: ["BMW-i3", "BMW i3 inverter built-in sensor."]
        },

        snsm: {
            12: ["KTY83-110", "KTY83-110 sensor."],
            13: ["KTY84-130", "KTY84-130 sensor."],
            14: ["Leaf", "Nissan Leaf motor built-in sensor."],
            15: ["KTY81-110", "KTY81-110 sensor."],
            16: ["Toyota", "Toyota motor built-in sensor."],
            21: ["OutlanderFront", "Mitsubishi Outlander front motor built-in sensor."],
            22: ["EpcosB57861-S", "Epcos B57861-S sensor."],
            23: ["ToyotaGen2", "Toyota Gen2 motor built-in sensor."]
        },

        pinswap: {
            1: ["Currents12", "Swap the two AC current sensor inputs."],
            2: ["SinCos", "Swap the resolver's sin/cos inputs."],
            4: ["PWMOutput13", "Swap PWM outputs 1 and 3."],
            8: ["PWMOutput23", "Swap PWM outputs 2 and 3."]
        },

        status: {
            1: ["UdcLow", "DC voltage below udcmin."],
            2: ["UdcHigh", "DC voltage above udcmax."],
            4: ["UdcBelowUdcSw", "DC voltage below udcsw -- contactor not yet allowed to close."],
            8: ["UdcLim", "DC voltage above udclim -- PWM shut down."],
            16: ["EmcyStop", "Emergency stop input active."],
            32: ["MProt", "Motor protection switch tripped."],
            64: ["PotPressed", "Throttle pot was pressed at power-up -- start blocked as a safety interlock."],
            128: ["TmpHs", "Heatsink over-temperature derating active."],
            256: ["WaitStart", "Waiting for the start sequence/interlocks to be satisfied."],
            512: ["BrakeCheck", "Brake pedal plausibility check failed."]
        }
    },

    /** @brief this whole file is written and verified against stm32-sine/FOC
     * specifically -- gated on inverter.isSineFirmwareFamily so that a sibling
     * firmware reusing the same param name for something else (confirmed to
     * happen -- see inverter.js) gets no tooltip at all rather than a
     * possibly-wrong one. Defaults to false (nothing shown) until the
     * connected device's version string has positively confirmed it's
     * stm32-sine/FOC. */
    get: function(item)
    {
        if ( inverter.isSineFirmwareFamily && item in docstrings.data )
        {
            return docstrings.data[item];
        }
        return "";
    },

    /** @brief per-option help text for an enum/bitmask param, e.g. for the
     * "AcHeat" option of opmode, or the "Currents12" bit of pinswap. Only
     * returned if liveLabel (the option text the connected firmware is
     * actually reporting right now, from param.enums) still matches what
     * this help text was written against -- see the file-level comment for
     * why (e.g. cruisemode=0 means something different on old firmware) --
     * and only for confirmed stm32-sine/FOC firmware, same as get() above.
     * @param item param/spot-value name
     * @param value the enum's numeric key (bitmask params: a single bit)
     * @param liveLabel the label the connected firmware reports for this
     *        value right now, i.e. param.enums[value] */
    getEnumHelp: function(item, value, liveLabel)
    {
        if ( inverter.isSineFirmwareFamily && item in docstrings.enumHelp && value in docstrings.enumHelp[item] )
        {
            var entry = docstrings.enumHelp[item][value];
            if ( entry[0] === liveLabel )
            {
                return entry[1];
            }
        }
        return "";
    }

};
