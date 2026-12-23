function dbName(uri){
  try{
    const u = new URL(uri);
    const p = u.pathname.replace(/^\//,'');
    return p || '(default)';
  } catch { return '(unparseable)'; }
}
console.log('SERVER_DB=' + dbName(process.env.MONGODB_URI || ''));
