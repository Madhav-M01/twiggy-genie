import { Problem } from './commerce.mjs';

const str = (maxLength = 140) => ({ type: 'string', minLength: 1, maxLength });
const num = (minimum, maximum, type = 'number') => ({ type, minimum, maximum });
const enumeration = (...choices) => ({ type: 'string', enum: choices });
const flag = { type: 'boolean' };
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const array = (items, maxItems) => ({ type: 'array', items, ...(maxItems && { maxItems }) });
const record = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const constraints = {
  diet: enumeration('veg', 'jain', 'eggetarian', 'nonveg'),
  exclude_allergens: array(str(80), 40), max_total: num(0.01, 100_000), max_eta_minutes: num(1, 300, 'integer')
};
const filters = {
  ...constraints, query: str(), dish_query: str(), cuisine: str(), veg: flag, jain_friendly: flag, max_price: num(0.01, 100_000),
  min_rating: num(0, 5), min_spice_level: num(0, 5, 'integer'), max_spice_level: num(0, 5, 'integer'),
  sort: enumeration('price', 'eta', 'recommended', 'rating'), limit: num(1, 60, 'integer')
};
const dish = {
  dish_id: str(), restaurant_id: str(), name: str(350), restaurant_name: str(350), cuisines: array(str(350)),
  price: num(0, 100_000), vegetarian: flag, jain_friendly: flag, egg_only: flag, allergens: array(str(350)),
  allergen_data_known: flag, spice_level: nullable(num(0, 5, 'integer')), rating: nullable(num(0, 5)),
  prep_minutes: { type: 'number' }, eta_minutes: nullable({ type: 'number' })
};
const dishOutput = record(dish, Object.keys(dish));
const restaurant = {
  restaurant_id: str(), id: str(), name: str(350), city: str(), area: { type: 'string' }, cuisines: array(str(350)),
  is_open: flag, rating: nullable(num(0, 5)), matching_dishes: array(dishOutput)
};
const line = { ...dish, quantity: num(1, 50, 'integer'), line_total: { type: 'number' } };
const cart = {
  items: array(record(line, Object.keys(line))), revision: { type: 'integer' }, total: { type: 'number' },
  currency: enumeration('INR'), eta_minutes: nullable({ type: 'number' }), default_budget: { type: 'number' },
  exceeds_default_budget: flag, requires_extra_confirmation: flag
};
const preview = { ...cart, confirmation_id: str(), expires_at: str(), message: str(350) };
const stage = enumeration('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED');
const order = { ...cart, delivery_address: str(350), city: str(), order_id: str(), status: stage, placed_at: str(),
  history: array(record({ status: stage, at: str() }, ['status', 'at'])) };
const defined = (name, description, input, required, output, handler, annotations) => ({
  name, description, inputSchema: record(input, required), outputSchema: record(output, Object.keys(output)), handler, annotations
});
const read = { readOnlyHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const destructive = { ...write, destructiveHint: true };
export const tools = [
  defined('search_restaurants', 'Find deliverable restaurants and specific dishes. Profile diet and allergens always apply. Provide the user’s budget and ETA when stated. Prices are in INR.', {
    ...filters, city: str(), restaurant_name: str(), area: str(), open_only: flag
  }, [], { restaurants: array(record(restaurant, Object.keys(restaurant))), dishes: array(dishOutput) }, 'search', read),
  defined('get_menu', 'List compatible dishes at a restaurant. A closed restaurant may be browsed but cannot accept orders.', {
    ...filters, restaurant_id: str()
  }, ['restaurant_id'], { restaurant_id: str(), name: str(350), is_open: flag, dishes: array(dishOutput) }, 'menu', read),
  defined('add_to_cart', 'Add a dish or change the cart. Use action set to change quantity, remove to delete a line, replace to swap two dishes, or clear to empty the cart. Pass user-specified max_total and exclusions. This does not submit an order.', {
    ...constraints, action: enumeration('add', 'set', 'remove', 'replace', 'clear'), dish_id: str(), replace_dish_id: str(),
    quantity: num(1, 50, 'integer'), expected_revision: num(0, Number.MAX_SAFE_INTEGER, 'integer')
  }, [], cart, 'changeCart', destructive),
  defined('view_cart', 'Read the current user’s cart, total, delivery estimate and budget flags.', {}, [], cart, 'cart', read),
  defined('preview_order', 'Validate and price the current cart without placing it. Show the user the items and total and wait for their explicit consent. If requires_extra_confirmation is true, ask again for approval of the exact total. The returned confirmation_id is short-lived.', constraints, [], preview, 'preview', write),
  defined('place_order', 'Submit the exact previewed cart after the user explicitly approves it. Requires the confirmation_id returned by preview_order. For a total over ₹2,000, set confirm_high_value only after the user separately approves that total. If exceeds_default_budget is true, set confirm_over_budget only after the user approves the total.', {
    confirmation_id: str(), confirm_high_value: flag, confirm_over_budget: flag
  }, ['confirmation_id'], order, 'place', destructive),
  defined('track_order', 'Read status and history for the current user’s order. Omit order_id to track the latest order.', { order_id: str() }, [], order, 'track', read),
  defined('cancel_order', 'Cancel the current user’s order before preparation starts, after the user asks to cancel. Omit order_id to use their latest order.', { order_id: str() }, [], order, 'cancel', destructive)
];
const definitions = new Map(tools.map(tool => [tool.name, tool]));
const aliases = {
  restaurantId: 'restaurant_id', dishId: 'dish_id', itemId: 'dish_id', item_id: 'dish_id', orderId: 'order_id',
  confirmationId: 'confirmation_id', confirmHighValue: 'confirm_high_value', maxPrice: 'max_price',
  maxTotal: 'max_total', maxEta: 'max_eta_minutes', max_eta: 'max_eta_minutes', maxEtaMinutes: 'max_eta_minutes',
  max_delivery_minutes: 'max_eta_minutes', max_delivery_eta: 'max_eta_minutes', minRating: 'min_rating',
  openOnly: 'open_only', is_veg: 'veg', vegetarian: 'veg', qty: 'quantity',
  allergens: 'exclude_allergens', excludeAllergens: 'exclude_allergens', restaurantName: 'restaurant_name',
  dishName: 'dish_query', dish_name: 'dish_query', q: 'query', budget: 'max_total', max_budget: 'max_total'
};
function validate(value, schema, name) {
  if (schema.enum && !schema.enum.includes(value)) throw new Problem('INVALID_ARGUMENT', name + ' has an unsupported value.');
  if (schema.type === 'string' && (typeof value !== 'string' || value.length < schema.minLength || value.length > schema.maxLength)) throw new Problem('INVALID_ARGUMENT', name + ' must be a nonempty string of at most ' + schema.maxLength + ' characters.');
  if (schema.type === 'boolean' && typeof value !== 'boolean') throw new Problem('INVALID_ARGUMENT', name + ' must be true or false.');
  if (['number', 'integer'].includes(schema.type) && (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value)) || value < schema.minimum || value > schema.maximum)) throw new Problem('INVALID_ARGUMENT', name + ' must be between ' + schema.minimum + ' and ' + schema.maximum + '.');
  if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length > schema.maxItems) throw new Problem('INVALID_ARGUMENT', name + ' must be a list with at most ' + schema.maxItems + ' entries.');
    value.forEach(entry => validate(entry, schema.items, name));
  }
}
export function callTool(commerce, user, name, args = {}) {
  const tool = definitions.get(name);
  if (!tool) throw new Problem('TOOL_NOT_FOUND', 'Unknown tool.', 404);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Problem('INVALID_ARGUMENT', 'Tool arguments must be an object.');
  const mapped = Object.create(null);
  for (const [key, value] of Object.entries(args)) {
    const target = Object.hasOwn(aliases, key) ? aliases[key] : key;
    if (!Object.hasOwn(tool.inputSchema.properties, target)) throw new Problem('INVALID_ARGUMENT', 'Unexpected argument ' + key + '.');
    if (Object.hasOwn(mapped, target)) throw new Problem('INVALID_ARGUMENT', 'Argument ' + target + ' was provided twice.');
    validate(value, tool.inputSchema.properties[target], target);
    mapped[target] = value;
  }
  for (const key of tool.inputSchema.required) if (!Object.hasOwn(mapped, key)) throw new Problem('MISSING_ARGUMENT', key + ' is required.');
  if (name === 'add_to_cart' && mapped.action !== 'clear' && !mapped.dish_id) throw new Problem('MISSING_ARGUMENT', 'dish_id is required.');
  if (name === 'add_to_cart' && mapped.action === 'replace' && !mapped.replace_dish_id) throw new Problem('MISSING_ARGUMENT', 'replace_dish_id is required.');
  return commerce[tool.handler](user, mapped);
}
const versions = new Set(['2025-11-25', '2025-06-18', '2025-03-26']);
const latest = '2025-11-25';
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
export function handleRpc(commerce, user, message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || (message.id !== undefined && !['string','number'].includes(typeof message.id))) {
    return rpcError(null, -32600, 'Invalid Request');
  }
  if (message.id === undefined) return null;
  const { id, method, params } = message;
  if (method === 'initialize') return rpcResult(id, {
    protocolVersion: versions.has(params?.protocolVersion) ? params.protocolVersion : latest,
    capabilities: { tools: {} }, serverInfo: { name: 'twiggy-commerce', version: '1.0.0' },
    instructions: 'Respect the user’s budget, diet and allergens. Show the order preview and obtain explicit consent before placing orders.'
  });
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') return rpcResult(id, { tools: tools.map(({ handler, ...tool }) => tool) });
  if (method !== 'tools/call') return rpcError(id, -32601, 'Method not found');
  if (typeof params?.name !== 'string' || !definitions.has(params.name)) return rpcError(id, -32602, 'Unknown tool');
  try {
    const result = callTool(commerce, user, params.name, params.arguments);
    return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
  } catch (error) {
    if (!(error instanceof Problem)) console.error('MCP tool error', error);
    const details = error instanceof Problem ? { code: error.code, message: error.message } : { code: 'INTERNAL_ERROR', message: 'The tool could not complete the request.' };
    return rpcResult(id, { isError: true, content: [{ type: 'text', text: JSON.stringify(details) }] });
  }
}
export { versions };
