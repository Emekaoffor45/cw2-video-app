const { CosmosClient } = require('@azure/cosmos');

// Keeps users in Cosmos DB: database "usersdb", container "users", partition key /id.
// The SDK waits and retries by itself when Cosmos DB answers 429 (over the RU/s limit).
function createCosmosStore({ endpoint, key }) {
  const users = new CosmosClient({ endpoint, key }).database('usersdb').container('users');
  return {
    async create(user) {
      try {
        await users.items.create(user);
        return true;
      } catch (err) {
        if (err.code === 409) return false; // this id already exists
        throw err;
      }
    },
    // A "point read": id + partition key, the cheapest read Cosmos DB offers (about 1 RU).
    async get(id) {
      const { resource } = await users.item(id, id).read();
      return resource || null;
    },
  };
}

module.exports = { createCosmosStore };
