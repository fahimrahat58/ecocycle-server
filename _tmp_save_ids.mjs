import fs from 'fs';
const ids = ["6b2b18b20bc0355cf2f1d314","6b2b19a20bc0355cf2f1d317","6b2b19b20bc0355cf2f1d31a"];
fs.writeFileSync('C:/Users/FAHIMM~1/AppData/Local/Temp/ecocycle-ui-created.json', JSON.stringify({requestIds:ids, serviceAreaIds:["6b2b18790bc0355cf2f1d313"]}));
console.log('ok');
