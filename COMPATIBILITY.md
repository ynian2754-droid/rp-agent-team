# Compatibility

| ElecKoi Windows x64 | PC source commit | Supplemented product database | RP Agent Team |
| --- | --- | --- | --- |
| v0.3.10 | `a0d0548ca967efa54579ab80eefbdef0244ff61d` | schema 21 | 0.9.13 |
| v0.3.6 | `6303ff18d666a281b794241be42602f6f1a5d7d5` | schema 20 | 0.9.12 |
| v0.3.4 | `99a57e50db93620fc57738f0074fa8b227f09d27` | schema 19 | 0.9.11 |
| v0.3.3 | `bd73a25ed02451cfbfd32ba485fd0b234bfcfbe3` | schema 19 | 0.9.9 to 0.9.11 |
| v0.3.0 | `b0f4a5dada412acb595d58678c7f468fec866eb0` | schema 18 | 0.9.8 |
| v0.2.21 | `924e30aa6d22b45cea67a4376843764e25b94657` | schema 18 | earlier builds |
| v0.2.20 | `7e1ee209c2b4cc0d14373a25c81fa024d0328597` | team schema 17 | earlier builds |

RP Agent Team 0.9.12 and 0.9.13 use DSH 0.2.2-rc.5. Versions 0.9.9 to 0.9.11 use DSH 0.2.2-rc.3. Both DSH versions use Cordis 4.1.0 and managed member activations through `subagents`. The supplement for each host version supplies product turn staging, durable receipts, archive identity mapping, headless rehearsal and trajectory integration. It adds `restrictDeclarations` to `dsh-tools` for scoped tool declarations. The plugin enforces the same restrictions on execution. In v0.3.10, the plugin registers its local delivery route with the host so the approved Team response stays visible while ordinary roleplay continues using the native reply tool. [Earlier supplements](host-patch/README.md)

Team configuration uses schema 2. The 「经历」 standard 0.3.24-rc12 and enhanced 0.3.27-rc12 preset files retain their original minimum plugin version, 0.9.8. The older 「经历」 exports and the reading-room example use the 0.9.0 knowledge, citation, presentation, provenance and transactional submission declarations. [Example preset](examples/knowledge-ledger-minimal.json)

The v0.3.0 host opens v0.2.21 team schema 18 and upgrades official schema 16 or 17 and v0.2.20 team schema 17. See the installation guide for stopped-profile migration, the local plugin build and DSH provider retries. [Installation and migration](docs/install-guide.zh-CN.md)
