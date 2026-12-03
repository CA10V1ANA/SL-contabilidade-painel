# Painel SL Contabilidade & Coworking

Painel financeiro e operacional do escritório em React, TypeScript, FastAPI e PostgreSQL. A versão de produção exige login com e-mail e senha e permite até três contas individuais. A recuperação de acesso é feita com o responsável pelo painel.

## Produção

O `vercel.json` compila a interface em `dist`. O FastAPI serve essa interface e as rotas `/api` no mesmo domínio. A instalação e a configuração do banco, das contas e do ambiente estão no [guia do backend](backend/README.md).

## Demonstração local

Para abrir a versão com dados fictícios no computador:

```powershell
npm ci
npm run build:demo
npm run preview:demo
```

Clique em **Entrar na demonstração** e use os formulários do Financeiro, Clientes, Atendimentos e Agenda para adicionar exemplos. Para retirar um registro, abra **Administração → Dados da demonstração**. O painel informa quando a remoção também afeta registros vinculados. As alterações ficam na aba atual e são descartadas ao recarregar.

## Contratos, recibos e mensalidades agrupadas

- Em **Clientes e empresas**, use **Cadastrar e gerar contrato** para abrir e baixar o PDF no modelo de quatro páginas da SL. O painel preenche a razão social, o CNPJ, o endereço e os dados do representante legal do cliente. Na ficha, use **Gerar contrato** para emitir outra via.
- Ao confirmar uma baixa em **Financeiro**, o painel abre um recibo com o valor e a data efetiva daquela movimentação. O histórico permite gerar novamente recibos de baixas ativas. Na ficha de um atendimento, **Gerar recibo** lista os recebimentos vinculados ao serviço.
- Na ficha da empresa atendida, selecione a **Empresa que centraliza o pagamento mensal** e registre a justificativa. As mensalidades agrupadas podem ser lançadas na empresa pagadora. Serviços avulsos continuam podendo ter lançamentos próprios.
- Na prévia do recibo, use **Imprimir ou salvar PDF**. Os documentos da demonstração são identificados como fictícios.

## Acompanhamento de cobranças e extrato

- No **Financeiro**, abra uma cobrança e use **Registrar contato** para salvar o resultado, uma promessa de pagamento e a data do próximo contato, quando houver.
- Em **Visão geral → Pendências do dia**, abra os grupos de promessas, retornos e recebimentos a conferir para chegar ao lançamento ou à baixa.
- No **Histórico de baixas** do lançamento, use **Anexar comprovante** para guardar um PDF, PNG ou JPEG de até 2 MB por baixa.
- Em **Clientes e empresas**, abra a ficha e escolha **Extrato da empresa**. Selecione o período e use **Imprimir ou salvar PDF** na prévia.

Na compilação integrada, `VITE_SL_DOCUMENT_LEGAL_NAME` e `VITE_SL_DOCUMENT_CNPJ` preenchem a identificação pública do escritório nos recibos. Esses valores entram no código entregue ao navegador. Os dados da SL usados nos contratos são configurados no servidor conforme o [guia do backend](backend/README.md). O painel solicita o CPF do representante da SL uma vez por sessão nesta aba e usa esse dado para gerar o PDF. As cláusulas, os honorários e as datas seguem o modelo fornecido pela SL.
