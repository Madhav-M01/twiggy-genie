import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { allergenMatches, cityKey, diets, isOpen, normalize, permits, travelMinutes } from './catalog.mjs';

const derive = promisify(scrypt);
const digest = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const parse = value => JSON.parse(value);
const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
export const money = paise => paise / 100;
export class Problem extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
function requireThat(condition, code, message, status) {
  if (!condition) throw new Problem(code, message, status);
}
const allergenList = (items, excluded) => items.some(item => excluded.some(avoid => allergenMatches(avoid, item)));
const fullDiet = value => normalize(value).replace(/[- ]/g, '').replace(/^vegetarian$/, 'veg').replace(/^nonvegetarian$/, 'nonveg');

export function createCommerce(catalog, options = {}) {
  const filename = options.database ?? ':memory:';
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  const now = options.now ?? Date.now;
  const stageMs = options.stageMs ?? 15_000;
  const confirmationMs = options.confirmationMs ?? 5 * 60_000;
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;" +
    "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE, password TEXT, profile TEXT NOT NULL, eval INTEGER NOT NULL DEFAULT 0);" +
    "CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expiry INTEGER NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS carts (user_id TEXT PRIMARY KEY REFERENCES users(id), revision INTEGER NOT NULL DEFAULT 0, lines TEXT NOT NULL DEFAULT '[]', constraints TEXT NOT NULL DEFAULT '{}');" +
    "CREATE TABLE IF NOT EXISTS confirmations (token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), revision INTEGER NOT NULL, expiry INTEGER NOT NULL, high INTEGER NOT NULL, consumed INTEGER NOT NULL DEFAULT 0);" +
    "CREATE INDEX IF NOT EXISTS confirmation_user ON confirmations(user_id, expiry);" +
    "CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), placed INTEGER NOT NULL, cancelled INTEGER, snapshot TEXT NOT NULL);" +
    "CREATE INDEX IF NOT EXISTS order_user ON orders(user_id, placed DESC);" +
    "CREATE TABLE IF NOT EXISTS conversations (user_id TEXT NOT NULL REFERENCES users(id), id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(user_id,id));"
  );
  function atomic(action) {
    db.exec('BEGIN IMMEDIATE');
    try { const value = action(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function profile(data, { evalUser = false } = {}) {
    requireThat(data && typeof data === 'object', 'INVALID_PROFILE', 'Provide a profile.');
    const diet = fullDiet(data.diet ?? 'nonveg');
    const city = catalog.cities.find(name => cityKey(name) === cityKey(data.city));
    const allergens = data.allergens ?? [];
    const budget = data.budget ?? 500;
    const address = typeof data.address === 'string' ? data.address.trim() : '';
    requireThat(diets.includes(diet), 'INVALID_DIET', 'Choose veg, Jain, eggetarian or nonveg.');
    requireThat(city, 'INVALID_CITY', 'Choose a supported city: ' + catalog.cities.join(', ') + '.');
    requireThat(Array.isArray(allergens) && allergens.length <= 40 && allergens.every(x => typeof x === 'string' && x.trim().length > 0 && x.length <= 80), 'INVALID_ALLERGENS', 'Provide allergens as a list of names.');
    requireThat(typeof budget === 'number' && Number.isFinite(budget) && budget > 0 && budget <= 100000, 'INVALID_BUDGET', 'Enter a budget between ₹0 and ₹100,000.');
    requireThat(address.length <= 350 && (evalUser || address.length >= 4), 'INVALID_ADDRESS', 'Enter your delivery address.');
    const coordinates = data.lat != null || data.lng != null;
    requireThat(!coordinates || (Number.isFinite(data.lat) && Math.abs(data.lat) <= 90 && Number.isFinite(data.lng) && Math.abs(data.lng) <= 180), 'INVALID_COORDINATES', 'Provide a valid latitude and longitude.');
    return { diet, city, allergens: [...new Set(allergens.map(normalize))], budget, address: address || city, ...(coordinates && { lat: data.lat, lng: data.lng }) };
  }
  function session(userId, evalUser = false) {
    const token = secret();
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(token), userId, now() + (evalUser ? 24 * 3600_000 : 7 * 24 * 3600_000));
    return token;
  }
  function authenticate(token) {
    const row = typeof token === 'string' && token.length <= 128
      ? db.prepare('SELECT u.id, u.email, u.profile, u.eval FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.token=? AND s.expiry>?').get(digest(token), now())
      : undefined;
    requireThat(row, 'UNAUTHORIZED', 'A valid account token is required.', 401);
    return { id: row.id, email: row.email, profile: parse(row.profile), eval: Boolean(row.eval) };
  }
  async function signUp(data) {
    const email = normalize(data?.email);
    requireThat(email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'INVALID_EMAIL', 'Enter a valid email.');
    requireThat(typeof data.password === 'string' && data.password.length >= 10 && data.password.length <= 128, 'INVALID_PASSWORD', 'Use 10 to 128 characters for your password.');
    const preferences = profile(data.profile ?? data);
    const salt = randomBytes(16).toString('hex');
    const hash = (await derive(data.password, salt, 64)).toString('hex');
    try {
      return atomic(() => {
        const id = randomUUID();
        db.prepare('INSERT INTO users(id,email,password,profile) VALUES (?,?,?,?)').run(id, email, salt + ':' + hash, JSON.stringify(preferences));
        db.prepare('INSERT INTO carts(user_id) VALUES (?)').run(id);
        return { token: session(id), profile: preferences };
      });
    } catch (error) {
      if (String(error.message).includes('users.email')) throw new Problem('EMAIL_EXISTS', 'This email already has an account.', 409);
      throw error;
    }
  }
  async function signIn(data) {
    const row = db.prepare('SELECT id,password,profile FROM users WHERE email=?').get(normalize(data?.email));
    const password = typeof data?.password === 'string' && data.password.length <= 128 ? data.password : '';
    const [salt, expected] = (row?.password ?? (('0'.repeat(32)) + ':' + '0'.repeat(128))).split(':');
    const equal = timingSafeEqual(await derive(password, salt, 64), Buffer.from(expected, 'hex'));
    requireThat(row && equal, 'UNAUTHORIZED', 'Email or password is incorrect.', 401);
    return { token: session(row.id), profile: parse(row.profile) };
  }
  function evalToken(data) {
    const preferences = profile(data, { evalUser: true });
    return atomic(() => {
      const id = randomUUID();
      db.prepare('INSERT INTO users(id,profile,eval) VALUES (?,?,1)').run(id, JSON.stringify(preferences));
      db.prepare('INSERT INTO carts(user_id) VALUES (?)').run(id);
      return { token: session(id, true) };
    });
  }
  function updateProfile(user, values) {
    const preferences = profile({ ...user.profile, ...values }, { evalUser: user.eval });
    return atomic(() => {
      db.prepare('UPDATE users SET profile=? WHERE id=?').run(JSON.stringify(preferences), user.id);
      db.prepare('UPDATE carts SET revision=revision+1 WHERE user_id=?').run(user.id);
      return preferences;
    });
  }
  const readCart = user => {
    const row = db.prepare('SELECT revision,lines,constraints FROM carts WHERE user_id=?').get(user.id);
    return { revision: row.revision, lines: parse(row.lines), constraints: parse(row.constraints) };
  };
  const serializeConstraints = (input, previous = {}) => ({
    ...previous,
    ...(input.diet !== undefined && { diet: input.diet }),
    ...(input.exclude_allergens !== undefined && { exclude_allergens: [...new Set([...(previous.exclude_allergens ?? []), ...input.exclude_allergens])] }),
    ...(input.max_total !== undefined && { max_total: input.max_total }),
    ...(input.max_eta_minutes !== undefined && { max_eta_minutes: input.max_eta_minutes })
  });
  function allowedDish(user, dish, constraints) {
    if (!permits(user.profile.diet, dish) || (constraints.diet && !permits(constraints.diet, dish))) return 'DIET_CONFLICT';
    const excluded = [...user.profile.allergens, ...(constraints.exclude_allergens ?? [])];
    if (excluded.length && (!dish.allergensKnown || allergenList(dish.allergens, excluded))) return 'ALLERGEN_CONFLICT';
    return null;
  }
  function summary(user, dish, restaurant) {
    const travel = travelMinutes(user.profile, restaurant);
    const cuisines = dish.cuisines.length ? dish.cuisines : restaurant.cuisines;
    return {
      dish_id: dish.id, restaurant_id: restaurant.id, name: dish.name, restaurant_name: restaurant.name, cuisines,
      price: money(dish.pricePaise), vegetarian: dish.vegetarian, jain_friendly: dish.jain, egg_only: dish.eggOnly,
      allergens: dish.allergens, allergen_data_known: dish.allergensKnown, spice_level: dish.spice,
      rating: Number.isFinite(dish.rating) ? dish.rating : Number.isFinite(restaurant.rating) ? restaurant.rating : null,
      prep_minutes: dish.prepMinutes, eta_minutes: travel === null ? null : dish.prepMinutes + travel
    };
  }
  function matches(user, dish, restaurant, query) {
    if (dish.available === false || ['false', 'no', '0'].includes(normalize(dish.available)) || allowedDish(user, dish, query)) return null;
    const row = summary(user, dish, restaurant);
    const needle = normalize(query.query);
    const target = normalize(dish.name + ' ' + restaurant.name);
    if (needle && !needle.split(/\s+/).every(word => target.includes(word))) return null;
    if (query.cuisine && !row.cuisines.some(name => normalize(name).includes(normalize(query.cuisine)))) return null;
    if (query.veg !== undefined && row.vegetarian !== query.veg) return null;
    if (query.jain_friendly !== undefined && row.jain_friendly !== query.jain_friendly) return null;
    if (query.dish_query && !normalize(dish.name).includes(normalize(query.dish_query))) return null;
    if (query.max_price !== undefined && row.price > query.max_price) return null;
    if (query.max_total !== undefined && row.price > query.max_total) return null;
    if (query.min_rating !== undefined && (row.rating === null || row.rating < query.min_rating)) return null;
    if (query.min_spice_level !== undefined && (row.spice_level === null || row.spice_level < query.min_spice_level)) return null;
    if (query.max_spice_level !== undefined && (row.spice_level === null || row.spice_level > query.max_spice_level)) return null;
    if (query.max_eta_minutes !== undefined && (row.eta_minutes === null || row.eta_minutes > query.max_eta_minutes)) return null;
    return row;
  }
  const compare = (sort = 'recommended') => (a, b) => {
    if (sort === 'price') return a.price - b.price || (b.rating ?? 0) - (a.rating ?? 0);
    if (sort === 'eta') return (a.eta_minutes ?? Infinity) - (b.eta_minutes ?? Infinity) || a.price - b.price;
    return (b.rating ?? 0) - (a.rating ?? 0) || (a.eta_minutes ?? 1e9) - (b.eta_minutes ?? 1e9) || a.price - b.price;
  };
  function restaurantFor(user, id) {
    const restaurant = catalog.restaurants.get(id);
    requireThat(restaurant && cityKey(restaurant.city) === cityKey(user.profile.city), 'RESTAURANT_NOT_FOUND', 'Restaurant is unavailable in your delivery city.', 404);
    return restaurant;
  }
  function search(user, query) {
    if (query.city && cityKey(query.city) !== cityKey(user.profile.city)) return { restaurants: [], dishes: [] };
    const all = [];
    const restaurants = [];
    for (const restaurant of catalog.restaurants.values()) {
      if (cityKey(restaurant.city) !== cityKey(user.profile.city)) continue;
      const open = isOpen(restaurant, new Date(now()));
      if (!open && query.open_only !== false) continue;
      if (query.restaurant_name && !normalize(restaurant.name).includes(normalize(query.restaurant_name))) continue;
      if (query.area && !normalize(restaurant.area).includes(normalize(query.area))) continue;
      const dishes = catalog.menus.get(restaurant.id).map(dish => matches(user, dish, restaurant, query)).filter(Boolean).sort(compare(query.sort));
      if (!dishes.length) continue;
      all.push(...dishes);
      restaurants.push({ restaurant_id: restaurant.id, id: restaurant.id, name: restaurant.name, city: restaurant.city,
        area: restaurant.area, cuisines: restaurant.cuisines, is_open: open,
        rating: Number.isFinite(restaurant.rating) ? restaurant.rating : null, matching_dishes: dishes.slice(0, 4) });
    }
    const ranked = all.sort(compare(query.sort));
    const rank = new Map();
    ranked.forEach((dish, index) => { if (!rank.has(dish.restaurant_id)) rank.set(dish.restaurant_id, index); });
    restaurants.sort((a, b) => rank.get(a.id) - rank.get(b.id));
    const limit = query.limit ?? 12;
    return { restaurants: restaurants.slice(0, limit), dishes: ranked.slice(0, limit) };
  }
  function menu(user, query) {
    const restaurant = restaurantFor(user, query.restaurant_id);
    return {
      restaurant_id: restaurant.id, name: restaurant.name, is_open: isOpen(restaurant, new Date(now())),
      dishes: catalog.menus.get(restaurant.id).map(dish => matches(user, dish, restaurant, query)).filter(Boolean)
        .sort(compare(query.sort)).slice(0, query.limit ?? 40)
    };
  }
  function cartSnapshot(user, cart, check = false) {
    let total = 0;
    let eta = 0;
    const items = cart.lines.map(line => {
      const dish = catalog.dishes.get(line.dishId);
      requireThat(dish, 'DISH_NOT_FOUND', 'A dish is no longer available.', 404);
      const restaurant = check ? restaurantFor(user, dish.restaurantId) : catalog.restaurants.get(dish.restaurantId);
      const ui = summary(user, dish, restaurant);
      if (check) {
        requireThat(isOpen(restaurant, new Date(now())), 'RESTAURANT_CLOSED', restaurant.name + ' is closed.', 409);
        requireThat(dish.available !== false && !['false', 'no', '0'].includes(normalize(dish.available)), 'DISH_UNAVAILABLE', 'This dish is unavailable.', 409);
        const conflict = allowedDish(user, dish, cart.constraints);
        if (conflict) throw new Problem(conflict, conflict === 'DIET_CONFLICT' ? dish.name + ' conflicts with your diet.' : dish.name + ' cannot be cleared against your allergens.', 409);
      }
      total += dish.pricePaise * line.quantity;
      eta = eta === null || ui.eta_minutes === null ? null : Math.max(eta, ui.eta_minutes);
      return { ...ui, quantity: line.quantity, line_total: money(dish.pricePaise * line.quantity) };
    });
    if (check) {
      if (cart.constraints.max_total !== undefined) requireThat(total <= Math.round(cart.constraints.max_total * 100), 'OVER_BUDGET', 'The cart total exceeds your requested limit.', 409);
      if (cart.constraints.max_eta_minutes !== undefined) requireThat(eta !== null && eta <= cart.constraints.max_eta_minutes, 'ETA_LIMIT', 'The cart cannot meet your requested delivery time.', 409);
    }
    return {
      items, revision: cart.revision, total: money(total), currency: 'INR',
      eta_minutes: items.length ? eta : null, default_budget: user.profile.budget,
      exceeds_default_budget: total > Math.round(user.profile.budget * 100), requires_extra_confirmation: total > 200000
    };
  }
  function currentUser(user) {
    return { ...user, profile: parse(db.prepare('SELECT profile FROM users WHERE id=?').get(user.id).profile) };
  }
  function changeCart(user, input) {
    return atomic(() => {
      user = currentUser(user);
      const current = readCart(user);
      if (input.expected_revision !== undefined) requireThat(current.revision === input.expected_revision, 'CART_CHANGED', 'Your cart changed. Review it and try again.', 409);
      let lines = current.lines;
      const action = input.action ?? 'add';
      if (action === 'clear') lines = [];
      else if (action === 'remove') {
        requireThat(lines.some(line => line.dishId === input.dish_id), 'NOT_IN_CART', 'That dish is not in your cart.', 404);
        lines = lines.filter(line => line.dishId !== input.dish_id);
      } else {
        const dish = catalog.dishes.get(input.dish_id);
        requireThat(dish, 'DISH_NOT_FOUND', 'That dish could not be found.', 404);
        const previous = lines.find(line => line.dishId === dish.id)?.quantity ?? 0;
        if (action === 'set') requireThat(previous, 'NOT_IN_CART', 'That dish is not in your cart.', 404);
        if (action === 'replace') {
          requireThat(lines.some(line => line.dishId === input.replace_dish_id), 'NOT_IN_CART', 'The dish to replace is not in your cart.', 404);
          lines = lines.filter(line => line.dishId !== input.replace_dish_id);
        }
        const quantity = action === 'add' ? previous + (input.quantity ?? 1) : input.quantity ?? 1;
        requireThat(quantity <= 50, 'QUANTITY_LIMIT', 'Choose at most 50 portions of one dish.');
        lines = [...lines.filter(line => line.dishId !== dish.id), { dishId: dish.id, quantity }];
      }
      requireThat(lines.length <= 30, 'CART_LIMIT', 'A cart can contain up to 30 different dishes.');
      const constraints = lines.length ? serializeConstraints(input, current.constraints) : {};
      const updated = { revision: current.revision + 1, lines, constraints };
      const snapshot = cartSnapshot(user, updated, action !== 'remove' && action !== 'clear');
      db.prepare('UPDATE carts SET revision=?,lines=?,constraints=? WHERE user_id=?').run(updated.revision, JSON.stringify(lines), JSON.stringify(constraints), user.id);
      return snapshot;
    });
  }
  function preview(user, input) {
    return atomic(() => {
      user = currentUser(user);
      const cart = readCart(user);
      requireThat(cart.lines.length, 'EMPTY_CART', 'Add a dish before reviewing your order.', 409);
      const constraints = serializeConstraints(input, cart.constraints);
      if (JSON.stringify(constraints) !== JSON.stringify(cart.constraints)) {
        cart.constraints = constraints;
        cart.revision += 1;
        db.prepare('UPDATE carts SET revision=?,constraints=? WHERE user_id=?').run(cart.revision, JSON.stringify(constraints), user.id);
      }
      const snapshot = cartSnapshot(user, cart, true);
      const confirmation_id = secret();
      const expiry = now() + confirmationMs;
      db.prepare('DELETE FROM confirmations WHERE user_id=? AND (expiry<=? OR (revision<>? AND consumed=0))').run(user.id, now(), cart.revision);
      db.prepare('INSERT INTO confirmations(token,user_id,revision,expiry,high) VALUES (?,?,?,?,?)')
        .run(digest(confirmation_id), user.id, cart.revision, expiry, Number(snapshot.requires_extra_confirmation));
      return { ...snapshot, confirmation_id, expires_at: new Date(expiry).toISOString(),
        message: snapshot.requires_extra_confirmation ? 'This order exceeds ₹2,000. Ask for explicit approval of the total before placing it.' : 'Show the total and ask for approval before placing the order.' };
    });
  }
  function orderView(row) {
    requireThat(row, 'ORDER_NOT_FOUND', 'That order could not be found.', 404);
    const elapsed = Math.max(0, (row.cancelled ?? now()) - row.placed);
    const stage = Math.min(stages.length - 1, Math.floor(elapsed / stageMs));
    const history = stages.slice(0, stage + 1).map((status, index) => ({ status, at: new Date(row.placed + index * stageMs).toISOString() }));
    if (row.cancelled !== null) history.push({ status: 'CANCELLED', at: new Date(row.cancelled).toISOString() });
    return { ...parse(row.snapshot), order_id: row.id, status: history.at(-1).status, placed_at: history[0].at, history };
  }
  function place(user, input) {
    return atomic(() => {
      user = currentUser(user);
      const confirmation = db.prepare('SELECT * FROM confirmations WHERE token=? AND user_id=?').get(digest(input.confirmation_id), user.id);
      const cart = readCart(user);
      requireThat(confirmation && !confirmation.consumed && confirmation.expiry > now() && confirmation.revision === cart.revision,
        'INVALID_CONFIRMATION', 'Review the current cart to obtain a new confirmation.', 409);
      const snapshot = cartSnapshot(user, cart, true);
      requireThat(!snapshot.requires_extra_confirmation || (confirmation.high && input.confirm_high_value === true),
        'HIGH_VALUE_CONFIRM_REQUIRED', 'Ask the user again to confirm the order total above ₹2,000.', 409);
      requireThat(!snapshot.exceeds_default_budget || input.confirm_over_budget === true || input.confirm_high_value === true,
        'OVER_DEFAULT_BUDGET_CONFIRM_REQUIRED', 'The total exceeds your default budget. Confirm the total before ordering.', 409);
      const id = randomUUID();
      const placed = now();
      const order = { ...snapshot, delivery_address: user.profile.address, city: user.profile.city };
      db.prepare('INSERT INTO orders(id,user_id,placed,snapshot) VALUES (?,?,?,?)').run(id, user.id, placed, JSON.stringify(order));
      db.prepare('UPDATE confirmations SET consumed=1 WHERE token=?').run(confirmation.token);
      db.prepare("UPDATE carts SET revision=revision+1,lines='[]',constraints='{}' WHERE user_id=?").run(user.id);
      return orderView({ id, placed, cancelled: null, snapshot: JSON.stringify(order) });
    });
  }
  function selectOrder(user, id) {
    return id ? db.prepare('SELECT * FROM orders WHERE user_id=? AND id=?').get(user.id, id)
      : db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY placed DESC,rowid DESC LIMIT 1').get(user.id);
  }
  function cancel(user, input) {
    return atomic(() => {
      const row = selectOrder(user, input.order_id);
      const order = orderView(row);
      if (order.status === 'CANCELLED') return order;
      requireThat(order.status === 'PLACED' || order.status === 'ACCEPTED', 'CANCELLATION_WINDOW_CLOSED', 'This order has already entered preparation.', 409);
      const cancelled = now();
      db.prepare('UPDATE orders SET cancelled=? WHERE id=? AND user_id=?').run(cancelled, row.id, user.id);
      return orderView({ ...row, cancelled });
    });
  }
  return {
    catalog, db, authenticate, signUp, signIn, evalToken, updateProfile, search, menu, changeCart, preview, place, cancel,
    cart: user => cartSnapshot(user, readCart(user)),
    track: (user, query) => orderView(selectOrder(user, query.order_id)),
    orders: user => db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY placed DESC,rowid DESC LIMIT 30').all(user.id).map(orderView),
    revoke: token => db.prepare('DELETE FROM sessions WHERE token=?').run(digest(token)),
    conversation: (user, id) => parse(db.prepare('SELECT data FROM conversations WHERE user_id=? AND id=?').get(user.id, id)?.data ?? '{}'),
    saveConversation: (user, id, state) => db.prepare('INSERT INTO conversations VALUES (?,?,?) ON CONFLICT(user_id,id) DO UPDATE SET data=excluded.data')
      .run(user.id, id, JSON.stringify(state))
  };
}
