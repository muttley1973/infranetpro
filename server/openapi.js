'use strict';
// ============================================================
//  server/openapi.js — specifica OpenAPI 3.0 della REST API v1 (read-only).
//
//  Scritta a mano e tenuta in sync con server/routes/api-v1.js. Servita su
//  /api/v1/openapi.json → consumabile da Swagger UI, generatori client, ecc.
//  Funzione (non file statico) così può ereditare info dinamiche se servisse.
// ============================================================

const PROJECT_ID = { name: 'id', in: 'path', required: true, schema: { type: 'integer' }, description: 'ID del progetto' };

function buildOpenApi() {
  return {
    openapi: '3.0.3',
    info: {
      title: 'InfraNet Pro API',
      version: '1.0.0',
      description: 'API REST read-only per leggere la documentazione di rete (inventario L1/L2, cavi, VLAN, rack) come fonte di verità. Pensata per consumer esterni: Ansible dynamic inventory, dashboard, wiki, automazioni. Autenticazione a token Bearer.',
      license: { name: 'AGPL-3.0-or-later' },
    },
    servers: [{ url: '/', description: 'Host corrente' }],
    security: [{ bearerAuth: [] }],
    tags: [
      { name: 'meta', description: 'Indice e descrizione dell\'API' },
      { name: 'projects', description: 'Progetti e inventario di rete' },
      { name: 'ansible', description: 'Dynamic inventory per Ansible' },
    ],
    paths: {
      '/api/v1': {
        get: {
          tags: ['meta'], summary: 'Indice dell\'API', operationId: 'getApiIndex',
          responses: { 200: { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiIndex' } } } }, 401: { $ref: '#/components/responses/Unauthorized' } },
        },
      },
      '/api/v1/openapi.json': {
        get: {
          tags: ['meta'], summary: 'Specifica OpenAPI (pubblica)', operationId: 'getOpenApi', security: [],
          responses: { 200: { description: 'Documento OpenAPI', content: { 'application/json': { schema: { type: 'object' } } } } },
        },
      },
      '/api/v1/projects': {
        get: {
          tags: ['projects'], summary: 'Elenco progetti (metadati)', operationId: 'listProjects',
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { projects: { type: 'array', items: { $ref: '#/components/schemas/ProjectMeta' } } } } } } },
            401: { $ref: '#/components/responses/Unauthorized' },
          },
        },
      },
      '/api/v1/projects/{id}': {
        get: {
          tags: ['projects'], summary: 'Inventario completo di un progetto', operationId: 'getProjectInventory', parameters: [PROJECT_ID],
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/Inventory' } } } },
            401: { $ref: '#/components/responses/Unauthorized' }, 404: { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/projects/{id}/devices': {
        get: {
          tags: ['projects'], summary: 'Solo l\'elenco device', operationId: 'getProjectDevices', parameters: [PROJECT_ID],
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { devices: { type: 'array', items: { $ref: '#/components/schemas/Device' } } } } } } },
            401: { $ref: '#/components/responses/Unauthorized' }, 404: { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/projects/{id}/links': {
        get: {
          tags: ['projects'], summary: 'Cavi e collegamenti radio (la topologia dichiarata)', operationId: 'getProjectLinks', parameters: [PROJECT_ID],
          description: 'Ogni collegamento con i suoi due capi (apparato e porta). `origin` dice se è dichiarato a mano o dedotto; `proof` è lo stato di prova dell\'ultima Verifica ed è `null` se il progetto non è mai stato verificato. Le note libere non escono.',
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { links: { type: 'array', items: { $ref: '#/components/schemas/Link' } } } } } } },
            401: { $ref: '#/components/responses/Unauthorized' }, 404: { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/projects/{id}/power-cables': {
        get: {
          tags: ['projects'], summary: 'Cavi di alimentazione (da una presa di PDU/UPS all\'ingresso di un apparato)', operationId: 'getProjectPowerCables', parameters: [PROJECT_ID],
          description: 'Ogni cavo con i suoi due capi. Il collegamento è quello che dice la presa; tipo, lunghezza e colore sono dati scritti dalla persona (null se non scritti). La nota libera non esce. `status`: ok · moved (la presa dice altro del registrato) · unplugged · gone.',
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { powerCables: { type: 'array', items: { $ref: '#/components/schemas/PowerCable' } } } } } } },
            401: { $ref: '#/components/responses/Unauthorized' }, 404: { $ref: '#/components/responses/NotFound' },
          },
        },
      },
      '/api/v1/projects/{id}/ansible-inventory': {
        get: {
          tags: ['ansible'], summary: 'Ansible dynamic inventory (formato --list)', operationId: 'getAnsibleInventory', parameters: [PROJECT_ID],
          description: 'Restituisce il JSON nel formato dynamic inventory di Ansible. `_meta.hostvars` di ogni host include `ansible_host` (=IP), `hostname`, `mac`, `brand`/`model`/`serial`/`firmware`, il contesto di rete della sua VLAN (`vlan`/`vlan_name`/`subnet`/`gateway`/`dns`), la collocazione (`rack`/`rack_id`/`rack_unit`) e la gestione (`snmp`/`wireless`/`mgmt_protocol`/`mgmt_url`). Gruppi: `type_*`, `vlan_*`, `rack_*`, `brand_*`, più `wireless` e `snmp_managed`. Solo i device con IP diventano host. Nessun segreto (mai la community SNMP né credenziali).',
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/AnsibleInventory' } } } },
            401: { $ref: '#/components/responses/Unauthorized' }, 404: { $ref: '#/components/responses/NotFound' },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'Token API mintato dall\'admin (Impostazioni → Token API). Header: Authorization: Bearer inp_…' },
      },
      responses: {
        Unauthorized: { description: 'Token mancante, non valido o revocato', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        NotFound: { description: 'Risorsa non trovata', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
      schemas: {
        Error: { type: 'object', properties: { error: { type: 'string' } } },
        ApiIndex: { type: 'object', properties: { name: { type: 'string' }, version: { type: 'string' }, endpoints: { type: 'array', items: { type: 'string' } } } },
        ProjectMeta: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' }, created_at: { type: 'string' }, updated_at: { type: 'string' } } },
        Vlan: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string', nullable: true }, subnet: { type: 'string', nullable: true }, gateway: { type: 'string', nullable: true }, dns: { type: 'string', nullable: true }, group: { type: 'string', description: 'Gruppo della VLAN dichiarato dal DCIM; assente se non c\'è' } } },
        Rack: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string', nullable: true }, sizeU: { type: 'integer', nullable: true } } },
        Device: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            type: { type: 'string', nullable: true, description: 'Tipo device (switch, router, pc, ap, …)' },
            brand: { type: 'string', nullable: true },
            model: { type: 'string', nullable: true },
            ip: { type: 'string', nullable: true },
            mac: { type: 'string', nullable: true, description: 'MAC normalizzato in UPPER — l\'identità del device' },
            hostname: { type: 'string', nullable: true, description: 'Nome di rete documentato (sysName)' },
            serial: { type: 'string', nullable: true, description: 'Numero di serie (inventario ENTITY-MIB)' },
            firmware: { type: 'string', nullable: true, description: 'Firmware / versione (testo libero)' },
            os: { type: 'string', nullable: true, description: 'Sistema operativo scelto dal menu (es. android, ios, windows, linux, bsd, routeros, ios-xe, junos, fortios, altro)' },
            vlan: { type: 'integer', nullable: true, description: 'VLAN derivata dall\'appartenenza IP↔subnet' },
            rack: { type: 'object', nullable: true, properties: { id: { type: 'string' }, name: { type: 'string', nullable: true }, u: { type: 'integer', nullable: true }, sizeU: { type: 'integer', nullable: true } } },
            snmp: { type: 'boolean', description: 'true se il device ha un\'integrazione SNMP configurata (la community NON è esposta)' },
            wireless: { type: 'boolean' },
            mgmtProtocol: { type: 'string', nullable: true, description: 'Protocollo di gestione (https/ssh/…) — solo IP, MAI credenziali' },
            mgmtUrl: { type: 'string', nullable: true, description: 'URL di gestione opzionale (solo IP, nessuna credenziale)' },
          },
        },
        LinkEnd: {
          type: 'object',
          properties: {
            device: { type: 'string', nullable: true, description: 'id dell\'apparato; null se il capo non è di un apparato noto' },
            deviceName: { type: 'string', nullable: true },
            port: { type: 'string', nullable: true, description: 'Numero o sigla della porta nel documento' },
            portName: { type: 'string', nullable: true, description: 'Descrizione, alias o ifName della porta; per una radio il suo nome' },
            transceiver: { type: 'string', nullable: true, enum: ['empty', 'fiber', 'copper', 'dac'], description: 'Il modulo che la persona dichiara nell\'alloggiamento (SFP/QSFP/combo) di questo capo; null se non dichiarato. Mai dedotto dal cavo' },
          },
        },
        PowerCableEnd: {
          type: 'object',
          properties: {
            device: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } } },
            label: { type: 'string', nullable: true }, number: { type: 'integer' }, type: { type: 'string', nullable: true },
          },
        },
        PowerCable: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            status: { type: 'string', enum: ['ok', 'moved', 'unplugged', 'gone'] },
            outlet: { $ref: '#/components/schemas/PowerCableEnd' },
            inlet: { $ref: '#/components/schemas/PowerCableEnd' },
            cable: { type: 'object', properties: { type: { type: 'string', nullable: true }, lengthM: { type: 'number', nullable: true }, color: { type: 'string', nullable: true } } },
            rack: { type: 'string', nullable: true },
            recorded: { type: 'boolean', description: 'true se la persona ha scritto almeno un dato del cavo' },
          },
        },
        Link: {
          type: 'object',
          properties: {
            id: { type: 'string', nullable: true },
            kind: { type: 'string', enum: ['cable', 'wireless'] },
            a: { $ref: '#/components/schemas/LinkEnd' },
            b: { $ref: '#/components/schemas/LinkEnd' },
            origin: { type: 'string', enum: ['declared', 'deduced'] },
            protocol: { type: 'string', nullable: true, description: 'Da dove è stato dedotto (lldp, cdp, …)' },
            proof: { type: 'string', nullable: true, enum: ['declared', 'declared-review', 'declared-shut', 'derived-strong', 'derived-weak', 'ghost'], description: 'Stato di prova del cavo; null = mai verificato' },
            label: { type: 'string', nullable: true },
            status: { type: 'string', nullable: true },
            medium: { type: 'string', nullable: true },
            connector: { type: 'string', nullable: true },
            category: { type: 'string', nullable: true },
            cableType: { type: 'string', nullable: true },
            lengthM: { type: 'number', nullable: true },
            color: { type: 'string', nullable: true },
            maxSpeed: { type: 'string', nullable: true },
            poe: { type: 'string', nullable: true },
            permanent: { type: 'boolean', nullable: true },
            installedAt: { type: 'string', nullable: true },
            mode: { type: 'string', nullable: true },
            trunkVlans: { type: 'array', nullable: true, items: { type: 'integer' } },
            lag: { type: 'string', nullable: true },
          },
        },
        Inventory: {
          type: 'object',
          properties: {
            id: { type: 'integer' }, name: { type: 'string', nullable: true }, updated_at: { type: 'string', nullable: true },
            counts: { type: 'object', properties: { devices: { type: 'integer' }, withIp: { type: 'integer' }, snmp: { type: 'integer' } } },
            vlans: { type: 'array', items: { $ref: '#/components/schemas/Vlan' } },
            racks: { type: 'array', items: { $ref: '#/components/schemas/Rack' } },
            devices: { type: 'array', items: { $ref: '#/components/schemas/Device' } },
          },
        },
        AnsibleInventory: {
          type: 'object',
          description: 'Formato Ansible dynamic inventory (--list). Le chiavi diverse da `_meta` e `all` sono gruppi con `{ hosts: [...] }`.',
          properties: {
            _meta: { type: 'object', properties: { hostvars: { type: 'object', additionalProperties: { type: 'object' } } } },
            all: { type: 'object', properties: { children: { type: 'array', items: { type: 'string' } } } },
          },
          additionalProperties: { type: 'object', properties: { hosts: { type: 'array', items: { type: 'string' } } } },
        },
      },
    },
  };
}

module.exports = { buildOpenApi };
