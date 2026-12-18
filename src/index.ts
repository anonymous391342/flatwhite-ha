import {FlatwhiteCoffeeCard} from './coffee';
import {FlatwhiteHomeCard} from './home';
import {FlatwhiteTeslaCard} from './tesla';
import {FlatwhiteVacuumCard} from './vacuum';
import {FlatwhiteVacuumDockCard} from './vacuum-dock';
import {FlatwhiteTvCard} from './tv';
import {FlatwhiteDishwasherCard} from './dishwasher';
import {FlatwhiteWasherCard} from './washer';
import {FlatwhiteWeatherCard} from './weather';
import {FlatwhitePrinterCard} from './printer';
import {FlatwhiteNetworkCard} from './network';
import {FlatwhiteEnergyCard} from './energy';
import {FlatwhiteEinkCard} from './eink';
import {FlatwhiteHumidifierCard} from './humidifier';
import {FlatwhitePurifierCard} from './purifier';
import {FlatwhiteFanCard} from './fan';
import {FlatwhiteRoomLightsCard} from './room-lights';
import {FlatwhiteApplianceCard} from './appliance';
import {FlatwhiteClimateCard} from './climate-card';
import {FlatwhiteClimateScaleCard} from './climate-scale';
import {FlatwhiteClimateRingsCard} from './climate-rings';
import {FlatwhiteClimateAiringCard} from './climate-airing';
import {FlatwhiteClimateAdvisorCard} from './climate-advisor';
import {FlatwhiteClimateNightCard} from './climate-night';
import {FlatwhiteClimateHeatCard} from './climate-heat';
import {FlatwhiteCameraCard} from './camera';
import {FlatwhitePetCard} from './pet';
import {FlatwhiteMaintenanceCard} from './maintenance';
import {startReloadTrace} from './reload-trace';
// TEMPORARY: records why the page reloads (see reload-trace.ts). Remove once the cause is known.
startReloadTrace();
if(!customElements.get('flatwhite-coffee-card'))customElements.define('flatwhite-coffee-card',FlatwhiteCoffeeCard);
// The home card creates the Tesla card with `new`, so the element must be defined before any home card builds.
if(!customElements.get('flatwhite-tesla-card'))customElements.define('flatwhite-tesla-card',FlatwhiteTeslaCard);
if(!customElements.get('flatwhite-vacuum-card'))customElements.define('flatwhite-vacuum-card',FlatwhiteVacuumCard);
if(!customElements.get('flatwhite-vacuum-dock-card'))customElements.define('flatwhite-vacuum-dock-card',FlatwhiteVacuumDockCard);
if(!customElements.get('flatwhite-tv-card'))customElements.define('flatwhite-tv-card',FlatwhiteTvCard);
if(!customElements.get('flatwhite-dishwasher-card'))customElements.define('flatwhite-dishwasher-card',FlatwhiteDishwasherCard);
// The home card creates the washer card with `new`, so it must be defined before any home card builds.
if(!customElements.get('flatwhite-washer-card'))customElements.define('flatwhite-washer-card',FlatwhiteWasherCard);
if(!customElements.get('flatwhite-printer-card'))customElements.define('flatwhite-printer-card',FlatwhitePrinterCard);
if(!customElements.get('flatwhite-network-card'))customElements.define('flatwhite-network-card',FlatwhiteNetworkCard);
if(!customElements.get('flatwhite-energy-card'))customElements.define('flatwhite-energy-card',FlatwhiteEnergyCard);
if(!customElements.get('flatwhite-eink-card'))customElements.define('flatwhite-eink-card',FlatwhiteEinkCard);
if(!customElements.get('flatwhite-camera-card'))customElements.define('flatwhite-camera-card',FlatwhiteCameraCard);
if(!customElements.get('flatwhite-pet-card'))customElements.define('flatwhite-pet-card',FlatwhitePetCard);
if(!customElements.get('flatwhite-weather-card'))customElements.define('flatwhite-weather-card',FlatwhiteWeatherCard);
if(!customElements.get('flatwhite-humidifier-card'))customElements.define('flatwhite-humidifier-card',FlatwhiteHumidifierCard);
// The card's name before it was renamed, so a dashboard that uses `custom:flatwhite-humidity-card` keeps working.
// A class can be defined only once, so the old name gets its own subclass.
if(!customElements.get('flatwhite-humidity-card'))customElements.define('flatwhite-humidity-card',class extends FlatwhiteHumidifierCard{});
if(!customElements.get('flatwhite-purifier-card'))customElements.define('flatwhite-purifier-card',FlatwhitePurifierCard);
// Only used inside the home card (`fans:`), which creates it with `new`; so it is defined but not offered in the card picker.
if(!customElements.get('flatwhite-fan-card'))customElements.define('flatwhite-fan-card',FlatwhiteFanCard);
// Also only inside the home card: the lights by room, created with `new`.
if(!customElements.get('flatwhite-room-lights-card'))customElements.define('flatwhite-room-lights-card',FlatwhiteRoomLightsCard);
// Also only inside the home card: the dishwasher and washer together, created with `new`.
if(!customElements.get('flatwhite-appliance-card'))customElements.define('flatwhite-appliance-card',FlatwhiteApplianceCard);
if(!customElements.get('flatwhite-climate-card'))customElements.define('flatwhite-climate-card',FlatwhiteClimateCard);
if(!customElements.get('flatwhite-climate-scale-card'))customElements.define('flatwhite-climate-scale-card',FlatwhiteClimateScaleCard);
if(!customElements.get('flatwhite-climate-rings-card'))customElements.define('flatwhite-climate-rings-card',FlatwhiteClimateRingsCard);
if(!customElements.get('flatwhite-climate-airing-card'))customElements.define('flatwhite-climate-airing-card',FlatwhiteClimateAiringCard);
if(!customElements.get('flatwhite-climate-advisor-card'))customElements.define('flatwhite-climate-advisor-card',FlatwhiteClimateAdvisorCard);
if(!customElements.get('flatwhite-climate-night-card'))customElements.define('flatwhite-climate-night-card',FlatwhiteClimateNightCard);
if(!customElements.get('flatwhite-climate-heat-card'))customElements.define('flatwhite-climate-heat-card',FlatwhiteClimateHeatCard);
// Only inside the home card (`maintenance:`), created with `new`; so it is defined but not offered in the card picker.
if(!customElements.get('flatwhite-maintenance-card'))customElements.define('flatwhite-maintenance-card',FlatwhiteMaintenanceCard);
if(!customElements.get('flatwhite-home-card'))customElements.define('flatwhite-home-card',FlatwhiteHomeCard);
const registry=(window as any).customCards||((window as any).customCards=[]);
if(!registry.some((c:any)=>c.type==='flatwhite-coffee-card'))registry.push({type:'flatwhite-coffee-card',name:'La Marzocco',description:'Linea Micra, Mini and Mini R in their real finishes, with machine controls.',preview:true});
if(!registry.some((c:any)=>c.type==='flatwhite-tesla-card'))registry.push({type:'flatwhite-tesla-card',name:'Tesla',description:'Battery, range, charging, lock, sentry, climate and quick actions for a Tesla Fleet car.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-vacuum-card'))registry.push({type:'flatwhite-vacuum-card',name:'Robot vacuum',description:'Live map, rooms, start / pause / dock and cleaning mode for Dreame and Mova vacuums.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-vacuum-dock-card'))registry.push({type:'flatwhite-vacuum-dock-card',name:'Robot vacuum (dock)',description:'Room pills, one-tap settings, dock status and manual mop drying / washing / emptying for Dreame and Mova docks.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-tv-card'))registry.push({type:'flatwhite-tv-card',name:'TV',description:'Your TV showing today\'s Two of a Kind illustration, with power, volume, apps and sources.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-dishwasher-card'))registry.push({type:'flatwhite-dishwasher-card',name:'Dishwasher',description:'Progress, finish time, programs, options, start and stop for Home Connect dishwashers.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-washer-card'))registry.push({type:'flatwhite-washer-card',name:'Washing machine',description:'Cycle, time left, door, problems and TwinDos detergent levels for Miele washing machines.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-printer-card'))registry.push({type:'flatwhite-printer-card',name:'3D printer',description:'Progress, camera, temperatures and AMS filament for Bambu Lab printers.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-network-card'))registry.push({type:'flatwhite-network-card',name:'Network',description:'Internet status, speed test and Tailscale devices.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-energy-card'))registry.push({type:'flatwhite-energy-card',name:'Electricity',description:'Your meter\'s latest day hour by hour and by rate, plus the week and the month.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-eink-card'))registry.push({type:'flatwhite-eink-card',name:'E-Ink canvas',description:'The photo on your BLOOMIN8 canvas, battery, next photo and sleep settings.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-camera-card'))registry.push({type:'flatwhite-camera-card',name:'Camera',description:'A calm live view; for Tapo cameras also privacy, pan / tilt, saved positions and what to detect.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-pet-card'))registry.push({type:'flatwhite-pet-card',name:'Pet',description:'Photo, battery, activity, sleep, weight, heart and breathing rate, and location for a Tractive GPS tracker.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-weather-card'))registry.push({type:'flatwhite-weather-card',name:'Weather',description:'The weather now, for the next hours and for the week, with temperature-range bars.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-humidifier-card'))registry.push({type:'flatwhite-humidifier-card',name:'Humidifier',description:'Room humidity, a target set from the outdoor temperature, speed and water level for the humidifiers in one room.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-purifier-card'))registry.push({type:'flatwhite-purifier-card',name:'Air purifier',description:'PM2.5 and its air-quality band, the other pollutants, mode, fan speed and filter life for a Blueair purifier.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-climate-card'))registry.push({type:'flatwhite-climate-card',name:'Climate',description:'Temperature, humidity and CO2 for each room from Meter Pro sensors.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-climate-scale-card'))registry.push({type:'flatwhite-climate-scale-card',name:'Climate (scale)',description:'Each room with temperature in large type, and CO2 and humidity as bars.',preview:false});
if(!registry.some((c:any)=>c.type==='flatwhite-home-card'))registry.push({type:'flatwhite-home-card',name:'Flatwhite Home',description:'A personal Home Assistant dashboard with rooms, lights, listening and coffee.',preview:false});
