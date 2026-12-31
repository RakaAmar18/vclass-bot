const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;

function validateMaterialFolder(folder) {
  if (folder === null) return;
  if (!folder || typeof folder !== 'object' || Array.isArray(folder) || !DRIVE_ID.test(folder.id)
    || typeof folder.name !== 'string' || !folder.name.trim() || folder.name.length > 500
    || typeof folder.revision !== 'string' || !/^[a-f0-9-]{36}$/i.test(folder.revision)) throw new Error('Pengaturan folder materi tidak valid.');
}

module.exports = { DRIVE_ID, validateMaterialFolder };
