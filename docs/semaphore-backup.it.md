# Backup degli apparati con Semaphore: guida breve

InfraNet Pro non tiene le configurazioni degli apparati: guarda dove un programma le salva e ne mostra lo stato. Questa guida mette in piedi tutto il giro
con [Semaphore](https://semaphoreui.com), l'interfaccia web di Ansible: Semaphore entra negli apparati e salva le configurazioni in una cartella;
InfraNet legge solo **nome, data e dimensione** dei file (mai il contenuto) e dice quali apparati sono coperti, in ritardo o mai fatti. Provata con Semaphore
2.18. La versione inglese è in [semaphore-backup.md](semaphore-backup.md); gli stessi passi sono nella scheda Guida dell'app (argomento *Backup*) e nei manuali.

## Cosa serve

- Un Semaphore funzionante, con un progetto e un repository (o una cartella) coi playbook. Esempi in [integrations/ansible/semaphore](../integrations/ansible/semaphore/README.md).
- Una cartella dove Semaphore scrive e InfraNet legge. In Docker, montala in InfraNet **in sola lettura** (`:ro`).
- Un account amministratore di InfraNet.

## I sei passi

**1. La cartella.** In *Impostazioni → Backup → Backup degli apparati* scrivi il percorso, premi **Salva** e **Prova**. La prova dice quanti file e quanti
apparati riconosce. Un file è di un apparato se il nome comincia con il suo «nome in Semaphore» e poi ha una data, per esempio `sw-core_2026-12-24_1352.cfg`.

**2. In Semaphore, per ogni apparato.** Crea una *chiave* (tipo «login con password»: utente e password dell'apparato), un *inventario* con l'apparato e
quella chiave, e due *modelli di attività*, **Backup** e **Ripristino**, ciascuno col suo playbook. In tutti e due accendi **Prompts: Limit**.

**3. Il token.** Nel tuo utente di Semaphore, *Chiavi API*, crea un token. In *Impostazioni → Backup → Ansible (Semaphore)* scrivi indirizzo e token, premi
**Prova**, scegli il progetto e **Salva**. Il token resta sul server: non torna mai al browser e non entra mai in progetti o esportazioni.

**4. Quale modello per quale apparato.** La tabella *Per sistema operativo* dà a ogni sistema operativo il suo modello di backup e di ripristino. La prima
riga vale per gli apparati senza sistema operativo indicato. Un sistema operativo indicato ma senza riga non ha modello, di proposito: il modello di un'altra
marca potrebbe finire «riuscito» senza fare niente, cioè un backup finto. Per un solo apparato, **Cambia…** in *Proprietà → Gestione → Backup* sceglie i suoi due modelli.

**5. L'apparato.** In *Proprietà → Gestione → Backup configurazione* scegli il metodo **Ansible** e scrivi in **Nome in Semaphore** il nome dell'apparato
nell'inventario: solo lettere, cifre, punto e trattino; le maiuscole contano. **Salva il progetto** (il server legge quello salvato) e premi **Esegui backup**.
Lo stato passa a «in esecuzione» e poi ad **Aggiornato**, e il file compare nella cartella.

**6. Il ripristino.** È **spento di serie**. L'amministratore lo accende con **Consenti il ripristino da InfraNet** in *Impostazioni → Backup → Ansible
(Semaphore)*. **Ripristina…** nella scheda dell'apparato chiede la versione (uno dei file della cartella), una **prova a secco** riuscita (vale per un solo
ripristino, 15 minuti), il nome dell'apparato per conferma, e prima di scrivere fa un **backup di sicurezza** che deve riuscire. Se spunti «È una prova» e
riesce, InfraNet scrive da solo «Ultima prova di ripristino», come dato misurato. Provalo prima su un apparato di laboratorio, poi spegni di nuovo la casella.

## Se qualcosa non va

Lo stato **Non riuscito** dice che il lavoro è fallito, non perché. Il testo è in Semaphore; InfraNet non lo legge mai perché può contenere segreti, e i
playbook d'esempio lo nascondono con `no_log`. Le cause incontrate nelle prove:

| Sintomo | Causa | Cosa fare |
|---|---|---|
| Fallisce, il testo del lavoro dice che nessun host corrisponde | «Nome in Semaphore» non è un host dell'inventario (le maiuscole contano) | scrivi il nome come nell'inventario |
| Parte con il nome vecchio | il progetto non era salvato | salva e rilancia |
| Fallisce in circa 7 secondi, apparato raggiungibile | SSH troppo vecchio: il client di Semaphore rifiuta gli algoritmi del 2010 | immagine o firmware più recente, o algoritmi moderni sull'apparato |
| Arista: fallisce su `show running-config` | l'utente entra in modalità utente | `ansible_become=yes` e `ansible_become_method=enable` nell'inventario |
| `command timeout` dopo 30 s | apparato lento o macchina virtuale carica | variabile `ANSIBLE_PERSISTENT_COMMAND_TIMEOUT` (per esempio 120) nell'ambiente del modello |
| «Ripristina…» non compare | il ripristino è spento, o l'apparato non ha un modello di ripristino | accendi la casella; scegli un modello di ripristino |

## Cosa è provato

Backup: Cisco IOS XE, ArubaOS-CX, Arista EOS, Juniper Junos, MikroTik RouterOS. Ripristino con una modifica vera: solo Cisco IOS XE. Gli altri playbook di
ripristino sono scritti ma non provati; la tabella è nel [README dei playbook](../integrations/ansible/semaphore/README.md).
