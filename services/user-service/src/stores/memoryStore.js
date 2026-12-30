// Keeps users in memory. Used by the tests and for running on a laptop without Azure.
function createMemoryStore() {
  const users = new Map();
  return {
    // Returns false if a user with this id already exists.
    async create(user) {
      if (users.has(user.id)) return false;
      users.set(user.id, { ...user });
      return true;
    },
    async get(id) {
      return users.get(id) || null;
    },
  };
}

module.exports = { createMemoryStore };
