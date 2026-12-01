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

## Contratos, recibos e mensalidades agrupadas

- Em **Clientes e empresas**, use **Cadastrar e gerar contrato** para abrir a minuta com os dados do cliente e as condições preenchidas. Para revisar os termos e gerar outra via, abra a ficha e use **Gerar contrato**.
- Ao confirmar uma baixa em **Financeiro**, o painel abre um recibo com o valor e a data efetiva daquela movimentação. O histórico permite gerar novamente recibos de baixas ativas. Na ficha de um atendimento, **Gerar recibo** lista os recebimentos vinculados ao serviço.
- Na ficha da empresa atendida, selecione a **Empresa que centraliza o pagamento mensal** e registre a justificativa. As mensalidades agrupadas podem ser lançadas na empresa pagadora. Serviços avulsos continuam podendo ter lançamentos próprios.
- Na prévia de qualquer documento, use **Imprimir ou salvar PDF**. Os documentos da demonstração são identificados como fictícios.

`npm run build` gera a versão integrada em `dist`. Ao publicar a versão ligada ao backend, ajuste `buildCommand` e `outputDirectory` no `vercel.json`.

Na compilação integrada, `VITE_SL_DOCUMENT_LEGAL_NAME`, `VITE_SL_DOCUMENT_CNPJ` e `VITE_SL_DOCUMENT_CRC` permitem preencher a identificação do escritório nos documentos. A minuta está disponível para revisão pela SL. O modelo contratual definitivo da SL pode ser incorporado quando for fornecido.
