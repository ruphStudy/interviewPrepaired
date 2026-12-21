/** Stops the run's in-memory MongoDB (all test databases vanish with it) and the OpenAI mock. */
module.exports = async () => {
  if (globalThis.__QA_OPENAI_MOCK__) await globalThis.__QA_OPENAI_MOCK__.close();
  if (globalThis.__QA_MONGOD__) await globalThis.__QA_MONGOD__.stop({ doCleanup: true, force: true });
};
