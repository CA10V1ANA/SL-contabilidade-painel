"""Carrega os dados fictícios somente em um banco sem lançamentos do painel."""

import json
from pathlib import Path
import subprocess

from .database import RevisionConflict, seed_empty_snapshot

ROOT = Path(__file__).resolve().parent.parent
GENERATOR = """
import { createFinanceDemo } from './src/finance.js';
import { createOperations } from './src/operations.js';

const date = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());
process.stdout.write(JSON.stringify({
  finance: createFinanceDemo(date),
  operations: createOperations(date)
}));
"""


def generate_snapshot():
    try:
        generated = subprocess.run(
            ['node', '--input-type=module', '-e', GENERATOR],
            cwd=ROOT, check=True, capture_output=True, encoding='utf-8', timeout=15,
        )
    except (FileNotFoundError, subprocess.SubprocessError) as problem:
        raise SystemExit('Não foi possível gerar a demonstração. Confira a instalação do Node.js.') from problem
    return json.loads(generated.stdout)


def main():
    try:
        seed_empty_snapshot(generate_snapshot())
    except RevisionConflict:
        raise SystemExit('O painel já tem dados cadastrados. Nenhum registro foi substituído.')
    print('Dados fictícios carregados no painel.')


if __name__ == '__main__':
    main()
