import argparse
import sys
from getpass import getpass

from pydantic import ValidationError

from .auth import AdminPasswordReset, Identity, InitialSetupClosed, create_first_admin, reset_admin_password


def main():
    parser = argparse.ArgumentParser(description='Gerencie as credenciais administrativas do painel SL.')
    commands = parser.add_subparsers(dest='command', required=True)
    admin = commands.add_parser('create-admin', help='Crie a primeira conta do painel.')
    admin.add_argument('--name', required=True)
    admin.add_argument('--email', required=True)
    recovery = commands.add_parser('reset-password', help='Defina uma senha temporária e preserve o MFA do administrador.')
    recovery.add_argument('--email', required=True)
    mfa_recovery = commands.add_parser('reset-mfa', help='Revogue o autenticador e os códigos de um administrador e defina uma senha temporária.')
    mfa_recovery.add_argument('--email', required=True)
    args = parser.parse_args()

    if not sys.stdin.isatty():
        parser.exit(2, 'Execute este comando em um terminal interativo para digitar a senha com segurança.\n')
    if args.command == 'reset-mfa' and input('O autenticador e os códigos anteriores deixarão de funcionar. Digite REDEFINIR para continuar: ') != 'REDEFINIR':
        parser.exit(2, 'Operação cancelada.\n')
    print('Use de 12 a 128 caracteres, com maiúscula, minúscula, número e símbolo.')
    password = getpass('Nova senha: ')
    if password != getpass('Confirme a senha: '):
        parser.exit(2, 'As senhas não coincidem.\n')
    try:
        if args.command in {'reset-password', 'reset-mfa'}:
            recovery_data = AdminPasswordReset(email=args.email, password=password)
            if not reset_admin_password(recovery_data, reset_mfa=args.command == 'reset-mfa'):
                parser.exit(2, 'Não foi encontrado um administrador ativo com esse e-mail.\n')
            print(f'Senha temporária definida para {recovery_data.email}. Sessões anteriores encerradas.')
            return
        identity = Identity(name=args.name, email=args.email, password=password)
        user, _ = create_first_admin(identity)
    except ValidationError as error:
        message = error.errors(include_input=False, include_url=False)[0]['msg'].removeprefix('Value error, ')
        parser.exit(2, f'{message}\n')
    except InitialSetupClosed:
        parser.exit(2, 'A conta inicial já existe. Use a administração do painel para criar outras contas.\n')
    print(f'Conta administrativa criada para {user.email}.')


if __name__ == '__main__':
    main()
