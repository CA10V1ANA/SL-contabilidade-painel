# Painel SL Contabilidade & Coworking

Demonstração do painel financeiro e operacional do escritório em React, TypeScript e Vite.

## Prévia para o cliente na Vercel

Importe a raiz do projeto na Vercel. O arquivo `vercel.json` usa Vite, executa `npm run build:demo` e publica a pasta `dist-demo`. A prévia funciona com dados fictícios, sem credenciais e sem conexão com o FastAPI ou PostgreSQL.

Para testar a mesma versão no computador:

```powershell
npm ci
npm run build:demo
npm run preview:demo
```

Clique em **Entrar na demonstração** e use os formulários do Financeiro, Clientes, Atendimentos e Agenda para adicionar exemplos. Para retirar um registro, abra **Administração → Dados da demonstração**. O painel informa quando a remoção também afeta registros vinculados. As alterações ficam na aba atual e são descartadas ao recarregar.

`npm run build` gera a versão integrada em `dist`. Ao publicar a versão ligada ao backend, ajuste `buildCommand` e `outputDirectory` no `vercel.json`.
