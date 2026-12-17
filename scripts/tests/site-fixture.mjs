export function seedSites(db) {
  db.exec(`CREATE TABLE EnterpriseNetworkLTP(id TEXT,tenantId TEXT,refParentNE TEXT);
    INSERT INTO EnterpriseNetworkLTP VALUES ('p1','T1','1'),('p2','T1','2'),('p3','T1','9'),('p4','T2','3');
    CREATE TABLE V_SITE(SITE_ID TEXT PRIMARY KEY, NAME TEXT, TENANT_ID TEXT);
    INSERT INTO V_SITE VALUES ('A','同名','T1'),('B','同名','T1'),('C','空站','T1'),('D','跨租户','T2');
    CREATE TABLE V_TENANT(REL_TENANT_ID TEXT PRIMARY KEY, TENANT_NAME TEXT);
    INSERT INTO V_TENANT VALUES ('T1','甲'),('T2','乙');
    CREATE TABLE EntNetworkElementView(id TEXT,name TEXT,ipAddress TEXT,mac TEXT,deviceType TEXT,sn TEXT,productName TEXT,
      unifiedStatus TEXT,manufacturer TEXT,classification TEXT,productModel TEXT,subClassName TEXT,
      tenantId TEXT,projectId TEXT,refParentSubnet TEXT,parentResId TEXT);`);
  const tables = ['EntNetworkElementView','PhysicalServerView','HuaweiStorageDevice',
    'FCSwitchDevice','EntPonElement','EntCollaborationElement'];
  for (const table of tables.slice(1)) db.exec('CREATE TABLE ' + table + ' AS SELECT * FROM EntNetworkElementView WHERE 0');
  const records = [
    [0,'1','0','A','A'], [0,'1','0','A','A'], [0,'2','2','A','B'], [0,'3','1','A'],
    [0,'4','3','B'], [0,'5',null,'B'], [0,'6','4','B'], [0,'7','0','D'],
    [0,'8','0',null], [0,'9','0','A',null,'T2'], [1,'1','0','A'], [1,'2','1','B'],
    [2,'1','0','A'], [3,'fc-1','0','A'], [4,'1','0','A'], [5,'1','0','A'],
  ];
  for (const [kind,id,status,project,subnet=null,tenant='T1'] of records) {
    db.prepare('INSERT INTO ' + tables[kind] +
      '(id,name,tenantId,unifiedStatus,projectId,refParentSubnet,classification) VALUES (?,?,?,?,?,?,?)')
      .run(id,id,tenant,status,project,subnet,kind === 4 ? 'ne.category.splitter' : 'LSW');
  }
  // The FC extension now uses the same ID as its storage inventory row.
  db.exec("INSERT INTO HuaweiStorageDevice(id,name,tenantId,unifiedStatus,projectId,deviceType) SELECT id,name,tenantId,unifiedStatus,projectId,'fcswitch' FROM FCSwitchDevice");
  return records;
}
