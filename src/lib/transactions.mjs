// Replica set members and mongos support transactions; a standalone server
// (self-hosted, no replica set) rejects them. Asked once per client.
const known = new WeakMap();

/** @param {import('mongodb').Db} db */
export function supportsTransactions(db) {
  let answer = known.get(db.client);
  if (!answer) {
    answer = db.admin().command({ hello: 1 })
      .then(hello => Boolean(hello.setName) || hello.msg === 'isdbgrid')
      .catch(error => { known.delete(db.client); throw error; });
    known.set(db.client, answer);
  }
  return answer;
}
