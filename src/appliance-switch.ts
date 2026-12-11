// The appliance switch's styles, in a module of their own: the dishwasher and washer cards add them to theirs, and
// appliance.ts (which imports those cards) builds the switch.

/**
 * The switch's styles, added to the dishwasher and washer cards' own (it lives in whichever card is showing).
 * The same shape as the room switch on the fan, humidifier and purifier cards: the appearance button (shown on
 * hover), then the machines as icons, each with a dot while it runs or waits to be unloaded. In the header it takes
 * the settings button's and the chip's place on the top row; the door chip moves to the footer.
 */
export const SWITCH_CSS = `
.appliance-switch {
  grid-column: 3 / -1; grid-row: 1; justify-self: end; align-self: start; margin-top: 4px;
  /* The fan card's switch exactly (coffee.css .segmented, glass.css): a translucent well, a 1px rim border and a fine
   * inner rim line, 24px corners and 3px padding. */
  display: inline-flex; align-items: center; padding: 3px; border-radius: 24px; background: var(--switch-well);
  border: 1px solid var(--rim-low); box-shadow: inset 0 0 0 1px var(--rim-low), inset 0 1px 0 var(--rim-low);
}
/* The fan card's switch background (glass.css --well), set here because the dishwasher card uses its own, darker --well
 * in dark mode: without this the switch got brighter on the washer. */
.light .appliance-switch { --switch-well: rgba(255, 255, 255, .42); }
.dark .appliance-switch { --switch-well: rgba(255, 238, 220, .09); }
@media (prefers-reduced-transparency: reduce) {
  .light .appliance-switch { --switch-well: rgba(20, 26, 36, .05); }
  .dark .appliance-switch { --switch-well: rgba(255, 255, 255, .06); }
}
.appliance-switch button {
  position: relative; flex: none; display: inline-grid; place-items: center; width: 38px; height: 33px; padding: 0;
  border: 0; border-radius: 20px; background: transparent; color: var(--fg);
}
.appliance-switch button + button { margin-left: 2px; }
.appliance-switch ha-icon { --mdc-icon-size: 18px; }
/* The selected machine: the coffee card's red (coffee.css --brand) with a white icon, flat like the fan card's selection. */
.light .appliance-switch { --pick: #ae2226; }
.dark .appliance-switch { --pick: #951717; }
.appliance-switch .tab.selected { background: var(--pick, #ae2226); color: #fff; }
/* A dot on a machine that is running or waiting to be unloaded, so the other one shows without switching to it. */
.appliance-switch .run { position: absolute; top: 5px; left: calc(50% + 6px); width: 6px; height: 6px; border-radius: 50%; background: var(--water); box-shadow: 0 0 0 2px var(--switch-well); }
.appliance-switch .tab:not(.active) .run { display: none; }
/* On the red of the selected machine the dot is white. */
.appliance-switch .tab.selected .run { background: #fff; box-shadow: none; }
/* The appearance button: folded away (no width, no gap) until the card is hovered or has focus. Always there on touch screens. */
.appliance-switch .settings-tab {
  width: 0; margin-right: -2px; overflow: hidden; opacity: 0;
  transition: width .28s cubic-bezier(.2, .8, .2, 1), margin .28s cubic-bezier(.2, .8, .2, 1), opacity .2s ease;
}
/* data-hover: set by the Appliances card while the pointer is on it. The switch moves into the other machine's card on
 * every switch, and that card only counts as hovered once the mouse moves; the attribute keeps the button open meanwhile. */
:host(:hover) .appliance-switch .settings-tab, :host(:focus-within) .appliance-switch .settings-tab, .appliance-switch[data-hover] .settings-tab { width: 33px; margin-right: 0; opacity: 1; }
@media (hover: none) { .appliance-switch .settings-tab { width: 33px; margin-right: 0; opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .appliance-switch .settings-tab { transition: none; } }
/* With the switch in the header the card's own settings button goes. */
header:has(.appliance-switch) > .settings { display: none; }
/* The door chip (door open or closed, Check machine) in the footer, between the two consumables: a chip, with no dot.
 * Where there is no footer (a Home Connect dishwasher) it stays in the header, under the switch. */
.consumables > .chip { grid-area: auto; align-self: center; height: 24px; margin: 0; padding: 0 10px; }
/* Three columns, the two sides equal, so the chip sits in the exact middle of the card on both machines, however wide
 * the labels beside it are (Rinse aid and Salt, TwinDos 1 and 2). Only while the chip shows. */
.consumables:has(> .chip:not([hidden])) { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; }
.consumables:has(> .chip:not([hidden])) > :last-child { justify-self: end; }
header:has(.appliance-switch) > .chip { grid-column: 3 / -1; grid-row: 2; justify-self: end; margin-top: 6px; }
/* A narrow card (phones, and the overview on a computer): the switch takes the top line on its own, full width (the machines share it), and the title and ring sit below it
 * with the whole line to themselves, so the title is not cut short. */
@container (max-width: 560px) {
  header:has(.appliance-switch) { position: relative; padding-top: 55px; }
  /* grid-area: auto, so the header (not a grid cell) is what it is placed in. */
  .appliance-switch { position: absolute; grid-area: auto; justify-self: stretch; top: 0; left: 0; right: 0; margin: 0; }
  .appliance-switch .tab { flex: 1 1 0; width: auto; }
}
`;
