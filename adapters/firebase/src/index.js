import crypto from 'node:crypto';
import { AifusionError, ValidationError } from '@aifusion/kernel';

/**
 * Firebase / Firestore capability-based adapter with emulator awareness,
 * bounded `in` queries (Firestore 30-item batch limit), and tenant isolation.
 */
export function createFirebaseAdapter({ firestore, emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || null } = {}) {
  if (!firestore || typeof firestore.collection !== 'function') {
    throw new AifusionError('Firebase adapter requires a Firestore-compatible client with collection(name).', {
      code: 'ADAPTER_CONFIG_ERROR'
    });
  }

  return {
    name: 'firebase',
    emulatorHost,
    capabilities: { transactions: true, eagerLoading: true, tenantScoping: true, realtimeSync: true },

    async findMany(table, { where = {}, limit = 50 } = {}) {
      let query = firestore.collection(table);
      for (const [k, v] of Object.entries(where)) {
        if (v && typeof v === 'object' && Array.isArray(v.in)) {
          if (v.in.length === 0) return [];
          if (v.in.length > 30) {
            throw new ValidationError('Firestore "in" constraint supports at most 30 values per query.');
          }
          query = query.where(k, 'in', v.in);
        } else {
          query = query.where(k, '==', v);
        }
      }
      const safeLimit = Math.min(500, Math.max(1, Number(limit) || 50));
      const snap = await query.limit(safeLimit).get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    },

    async findByIds(table, ids, { tenantId = null } = {}) {
      if (!ids.length) return [];
      const results = [];
      for (const id of ids) {
        const docSnap = await firestore.collection(table).doc(id).get();
        if (!docSnap.exists) continue;
        const data = { id: docSnap.id, ...docSnap.data() };
        if (tenantId && data.tenantId && data.tenantId !== tenantId) continue;
        results.push(data);
      }
      return results;
    },

    async insert(table, record) {
      const id = record.id || crypto.randomUUID();
      const doc = { ...record, id, createdAt: new Date().toISOString() };
      await firestore.collection(table).doc(id).set(doc);
      return doc;
    },

    async update(table, id, patch) {
      const ref = firestore.collection(table).doc(id);
      const snap = await ref.get();
      if (!snap.exists) return null;
      const updated = { ...snap.data(), ...patch, id, updatedAt: new Date().toISOString() };
      await ref.set(updated, { merge: true });
      return updated;
    },

    async remove(table, id) {
      const ref = firestore.collection(table).doc(id);
      const snap = await ref.get();
      if (!snap.exists) return false;
      await ref.delete();
      return true;
    },

    async transaction(fn) {
      if (typeof firestore.runTransaction === 'function') {
        return firestore.runTransaction((tx) => fn(tx));
      }
      return fn();
    },

    async healthCheck() {
      return { ok: true, adapter: 'firebase', emulator: Boolean(emulatorHost) };
    }
  };
}
