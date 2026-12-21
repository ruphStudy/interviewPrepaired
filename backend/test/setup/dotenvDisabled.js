/**
 * Stand-in for the `dotenv` package inside Jest (mapped in jest.config.js).
 * Tests never load backend/.env, which may hold the development database URI
 * and real provider keys. The environment comes from qaSafety.setup.js only.
 */
const empty = () => ({ parsed: {} });
module.exports = { config: empty, configDotenv: empty, parse: () => ({}), populate: () => undefined };
module.exports.default = module.exports;
