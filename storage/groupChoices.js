const { findParticipant, isAdmin } = require('../identity');

// Groups whose real participant list contains the actor. Membership is never
// inferred from ownership or roles, so one person's groups cannot be shown to
// another. `admin` additionally requires an admin role in that group.
function memberGroups(all, aliases, { admin = false, exclude } = {}) {
  return Object.entries(all || {}).filter(([id, entry]) => {
    if (id === exclude) return false;
    const member = findParticipant(entry?.participants, aliases);
    return Boolean(member) && (!admin || isAdmin(member));
  });
}

module.exports = { memberGroups };
