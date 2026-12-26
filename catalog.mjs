import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const centers = {
  Bengaluru: [12.9716, 77.5946], Bangalore: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777], Delhi: [28.6139, 77.209], 'New Delhi': [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867], Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567],
  Kolkata: [22.5726, 88.3639], Gurugram: [28.4595, 77.0266], Gurgaon: [28.4595, 77.0266]
};
export const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
export const cityKey = value => normalize(value).replace(/^bangalore$/, 'bengaluru').replace(/^new delhi$/, 'delhi').replace(/^gurgaon$/, 'gurugram');
const pick = (row, ...keys) => keys.map(key => row[key]).find(value => value !== undefined && value !== null);
const list = value => Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/[,;|]/).map(item => item.trim()).filter(Boolean) : [];
const flag = value => value === true || value === 1 || ['true', 'yes', '1', 'veg', 'vegetarian', 'open'].includes(normalize(value));
const num = value => value === '' || value == null ? NaN : Number(value);
const spiceLevel = value => ({
  '0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, none: 0, mild: 1, medium: 2, spicy: 3, hot: 3, 'very spicy': 4, 'extra hot': 4
})[normalize(value)] ?? null;
const allergenAliases = new Map([
  ['peanuts', 'peanut'], ['groundnut', 'peanut'], ['groundnuts', 'peanut'], ['moongfali', 'peanut'],
  ['tree nuts', 'tree_nut'], ['tree nut', 'tree_nut'], ['tree_nuts', 'tree_nut'], ['nuts', 'tree_nut'], ['nut', 'tree_nut'],
  ['cashew', 'tree_nut'], ['cashews', 'tree_nut'], ['almond', 'tree_nut'], ['almonds', 'tree_nut'],
  ['walnut', 'tree_nut'], ['pistachio', 'tree_nut'], ['milk', 'dairy'], ['lactose', 'dairy'],
  ['eggs', 'egg'], ['wheat', 'gluten'], ['soya', 'soy'], ['sesame seeds', 'sesame'],
  ['prawn', 'shellfish'], ['prawns', 'shellfish'], ['shrimp', 'shellfish'], ['crab', 'shellfish'], ['seafood', 'shellfish']
]);
export const allergenKey = value => allergenAliases.get(normalize(value)) ?? normalize(value);
export function allergenMatches(avoided, present) {
  const key = allergenKey(avoided);
  const other = allergenKey(present);
  return key === other || (['nuts', 'nut'].includes(normalize(avoided)) && other === 'peanut') ||
    (normalize(avoided) === 'seafood' && other === 'fish');
}
export const diets = ['veg', 'jain', 'eggetarian', 'nonveg'];
export function permits(diet, dish) {
  if (diet === 'jain') return dish.vegetarian && dish.jain;
  if (diet === 'veg') return dish.vegetarian;
  if (diet === 'eggetarian') return dish.vegetarian || dish.eggOnly;
  return true;
}
function location(row) {
  const source = row.location && typeof row.location === 'object' ? row.location : {};
  return [num(pick(row, 'lat', 'latitude') ?? pick(source, 'lat', 'latitude')), num(pick(row, 'lng', 'lon', 'longitude') ?? pick(source, 'lng', 'lon', 'longitude'))];
}
function toRestaurant(row) {
  const [lat, lng] = location(row);
  return {
    id: String(pick(row, 'id', 'restaurant_id', 'restaurantId') ?? ''), name: String(pick(row, 'name', 'restaurant_name') ?? ''),
    city: String(row.city ?? row.location?.city ?? ''), area: String(pick(row, 'area', 'locality', 'neighborhood') ?? row.location?.area ?? ''),
    cuisines: list(pick(row, 'cuisines', 'cuisine')), rating: num(pick(row, 'rating', 'restaurant_rating')), lat, lng,
    distanceKm: num(pick(row, 'distance_km', 'distanceKm')), open: pick(row, 'is_open', 'isOpen', 'open', 'status'),
    hours: pick(row, 'open_hours', 'hours', 'opening_hours', 'openingHours'), opensAt: pick(row, 'opens_at', 'opensAt', 'open_time'),
    closesAt: pick(row, 'closes_at', 'closesAt', 'close_time')
  };
}
function toDish(row) {
  const label = normalize(pick(row, 'veg_type', 'diet', 'diet_type', 'food_type', 'type', 'veg_nonveg', 'dietary_type')).replace(/[-_ ]/g, '');
  const allergens = pick(row, 'allergens', 'contains_allergens');
  const traces = pick(row, 'may_contain', 'mayContain', 'cross_contamination');
  const jain = flag(pick(row, 'is_jain', 'jain', 'jain_friendly', 'jainFriendly', 'is_jain_friendly')) || label === 'jain';
  const vegetarian = flag(pick(row, 'is_veg', 'veg', 'isVeg', 'vegetarian', 'is_vegetarian')) || ['veg', 'vegetarian', 'jain', 'vegan'].includes(label);
  const id = String(pick(row, 'id', 'dish_id', 'dishId', 'item_id') ?? '');
  const restaurantId = String(pick(row, 'restaurant_id', 'restaurantId', 'restaurant') ?? '');
  return {
    id, restaurantId, name: String(pick(row, 'name', 'dish_name', 'item_name') ?? ''),
    cuisines: list(pick(row, 'cuisine', 'cuisines')), vegetarian, jain,
    eggOnly: ['egg', 'eggetarian', 'eggetarianonly', 'eggonly', 'ovo'].includes(label) || flag(pick(row, 'egg_only', 'is_eggetarian')),
    allergens: [...new Set([...list(allergens), ...list(traces)].map(normalize))],
    allergensKnown: Array.isArray(allergens) || typeof allergens === 'string',
    pricePaise: Math.round(num(pick(row, 'price', 'price_inr', 'price_rupees', 'priceINR')) * 100),
    prepMinutes: num(pick(row, 'prep_time_minutes', 'prep_time_min', 'prep_minutes', 'prepTime', 'prep_mins', 'prep_time', 'prepTimeMinutes')),
    spice: spiceLevel(pick(row, 'spice_level', 'spiceLevel', 'spice')), rating: num(row.rating),
    available: pick(row, 'is_available', 'available', 'isAvailable')
  };
}
function findFile(directory, pattern) {
  if (!existsSync(directory)) return null;
  const file = readdirSync(directory, { recursive: true }).find(name => pattern.test(name.split(/[/\\]/).at(-1)));
  return file ? join(directory, file) : null;
}
export function readDataset(directory) {
  function read(pattern, keys) {
    const file = findFile(directory, pattern);
    if (!file) throw new Error('Missing dataset JSON in ' + directory + ' for ' + keys[0]);
    const data = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const rows = Array.isArray(data) ? data : pick(data, ...keys, 'data');
    if (!Array.isArray(rows)) throw new Error('Expected an array in ' + file);
    return rows;
  }
  return {
    restaurants: read(/restaurants.*\.json$/i, ['restaurants']),
    dishes: read(/(?:dishes|menus|menu_items).*\.json$/i, ['dishes', 'menus', 'items']),
    intents: () => read(/(?:intents|eval|cases).*\.json$/i, ['intents', 'cases', 'scenarios'])
  };
}
function clockMinutes(value) {
  const match = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  if (match[3]) hour = hour % 12 + (normalize(match[3]) === 'pm' ? 12 : 0);
  const minute = Number(match[2]);
  return hour > 23 || minute > 59 ? null : hour * 60 + minute;
}
export function isOpen(restaurant, now) {
  const status = normalize(restaurant.open);
  if (restaurant.open != null && (restaurant.open === false || ['false', '0', 'closed', 'offline', 'no'].includes(status))) return false;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const part = type => parts.find(entry => entry.type === type)?.value;
  const weekday = part('weekday').toLowerCase();
  const hours = restaurant.hours;
  const schedule = hours?.[weekday] ?? hours?.[weekday.slice(0, 3)] ?? hours;
  if (normalize(schedule) === 'closed' || schedule === false || schedule?.closed === true) return false;
  const pair = typeof schedule === 'string' ? schedule.split(/\s*[-–]\s*/) : Array.isArray(schedule) ? schedule : [];
  const start = clockMinutes(restaurant.opensAt ?? schedule?.open ?? schedule?.opens ?? pair[0]);
  const end = clockMinutes(restaurant.closesAt ?? schedule?.close ?? schedule?.closes ?? pair[1]);
  if (start === null || end === null || start === end) return true;
  const minute = Number(part('hour')) * 60 + Number(part('minute'));
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}
function distance(profile, restaurant) {
  const origin = Number.isFinite(profile.lat) && Number.isFinite(profile.lng)
    ? [profile.lat, profile.lng] : Object.entries(centers).find(([name]) => cityKey(name) === cityKey(profile.city))?.[1];
  if (origin && Number.isFinite(restaurant.lat) && Number.isFinite(restaurant.lng)) {
    const radians = deg => deg * Math.PI / 180;
    const a = Math.sin(radians(restaurant.lat - origin[0]) / 2) ** 2 +
      Math.cos(radians(origin[0])) * Math.cos(radians(restaurant.lat)) *
      Math.sin(radians(restaurant.lng - origin[1]) / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
  }
  return Number.isFinite(restaurant.distanceKm) && restaurant.distanceKm >= 0 ? restaurant.distanceKm : null;
}
export function travelMinutes(profile, restaurant) {
  const km = distance(profile, restaurant);
  return km === null ? null : Math.max(4, Math.ceil(km * 1.2 / 20 * 60));
}
export function buildCatalog(raw) {
  const restaurants = new Map(raw.restaurants.map(toRestaurant).map(row => [row.id, row]));
  const dishes = new Map(raw.dishes.map(toDish).map(row => [row.id, row]));
  if (!restaurants.size || !dishes.size || restaurants.size !== raw.restaurants.length || dishes.size !== raw.dishes.length ||
      [...restaurants.values()].some(row => !row.id || !row.name || !row.city) ||
      [...dishes.values()].some(row => !row.id || !row.name || !restaurants.has(row.restaurantId) ||
        !Number.isSafeInteger(row.pricePaise) || row.pricePaise <= 0 || !Number.isFinite(row.prepMinutes) || row.prepMinutes < 0)) {
    throw new Error('The catalogue contains incomplete records, duplicate IDs, or unsupported dataset fields.');
  }
  const menus = new Map([...restaurants.keys()].map(id => [id, []]));
  for (const dish of dishes.values()) menus.get(dish.restaurantId).push(dish);
  const cuisineNames = [...new Set([...restaurants.values(), ...dishes.values()].flatMap(row => row.cuisines))].sort();
  return { restaurants, dishes, menus, cuisineNames, cities: [...new Set([...restaurants.values()].map(row => row.city))].sort() };
}
