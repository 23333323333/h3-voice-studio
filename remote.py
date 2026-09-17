"""AutoDL helper for the packaged studio. Token comes from .env next to this file or AUTODL_TOKEN."""
import argparse
import json
import os
import sys
import time
from pathlib import Path

import paramiko
import requests
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parent
ENV_FILE = Path(os.environ.get('H3_AUTODL_ENV') or (ROOT / '.env'))
INSTANCE = os.environ.get('H3_INSTANCE') or 'pro-78921eb593e3'
BASE = 'https://www.autodl.art/api/v1/adl_dev/dev/instance/pro/'


def token():
    values = {}
    if ENV_FILE.exists():
        values = dotenv_values(ENV_FILE)
    tok = os.environ.get('AUTODL_TOKEN') or values.get('AUTODL_TOKEN')
    if tok:
        tok = str(tok).strip().strip('"').strip("'")
    if not tok:
        raise RuntimeError('AUTODL_TOKEN missing; copy .env.example to .env')
    return tok


def headers():
    return {'Authorization': token()}


def api(action):
    r = requests.get(BASE + action, params={'instance_uuid': INSTANCE}, headers=headers(), timeout=60)
    r.raise_for_status()
    result = r.json()
    if result.get('code') != 'Success':
        raise RuntimeError('AutoDL API failed: ' + str(result.get('code')))
    return result['data']


def api_post(action, body):
    r = requests.post(BASE + action, json=body, headers=headers(), timeout=60)
    r.raise_for_status()
    result = r.json()
    if result.get('code') != 'Success':
        raise RuntimeError('AutoDL API failed: ' + str(result.get('code')) + ' ' + str(result.get('msg')))
    return result.get('data')


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--command')
    p.add_argument('--script')
    p.add_argument('--timeout', type=int, default=45)
    p.add_argument('--upload-dir')
    p.add_argument('--upload-dest')
    p.add_argument('--upload-file')
    p.add_argument('--download-file')
    p.add_argument('--download-dest')
    p.add_argument('--power-off', action='store_true')
    p.add_argument('--power-on', action='store_true')
    args = p.parse_args()
    if args.power_off and args.power_on:
        raise RuntimeError('choose --power-off or --power-on, not both')
    status = api('status')
    print(json.dumps({'instance': INSTANCE, 'status': status}), flush=True)
    if args.power_off:
        if status != 'running':
            print(json.dumps({'power_off': 'already_stopped', 'status': status}), flush=True)
            return
        api_post('power_off', {'instance_uuid': INSTANCE})
        for _ in range(30):
            time.sleep(2)
            status = api('status')
            print(json.dumps({'instance': INSTANCE, 'status': status}), flush=True)
            if status != 'running':
                print(json.dumps({'power_off': 'ok', 'status': status}), flush=True)
                return
        raise RuntimeError('instance still running after power_off')
    if args.power_on:
        if status == 'running':
            print(json.dumps({'power_on': 'already_running', 'status': status}), flush=True)
            return
        api_post('power_on', {'instance_uuid': INSTANCE, 'payload': 'gpu'})
        print(json.dumps({'power_on': 'requested'}), flush=True)
        return
    if not args.command and not args.script and not args.upload_dir and not args.upload_file and not args.download_file:
        snap = api('snapshot')
        print(json.dumps({k: snap.get(k) for k in ('name', 'snapshot_gpu_alias_name', 'payg_price', 'cg_application_info', 'usage_info')}, ensure_ascii=False))
        return
    if status != 'running':
        raise RuntimeError('Instance is not running')
    snap = api('snapshot')
    ssh = paramiko.SSHClient()
    ssh.load_system_host_keys()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(snap['proxy_host'], port=int(snap['ssh_port']), username='root', password=snap['root_password'], look_for_keys=False, allow_agent=False, timeout=20)
    try:
        if args.download_file:
            dest = Path(args.download_dest).resolve()
            dest.parent.mkdir(parents=True, exist_ok=True)
            ssh.open_sftp().get(args.download_file, str(dest))
            print('DOWNLOAD_FILE', dest, dest.stat().st_size, flush=True)
            return
        if args.upload_file:
            src = Path(args.upload_file).resolve()
            if not src.is_file() or not args.upload_dest:
                raise RuntimeError('upload-file requires an existing file and --upload-dest')
            parent = args.upload_dest.rsplit('/', 1)[0]
            ssh.exec_command('mkdir -p ' + parent)[1].read()
            ssh.open_sftp().put(str(src), args.upload_dest)
            print('UPLOAD_FILE', src.name, src.stat().st_size, args.upload_dest, flush=True)
            return
        if args.upload_dir:
            local = Path(args.upload_dir).resolve()
            if not local.is_dir() or not args.upload_dest:
                raise RuntimeError('upload requires an existing directory and --upload-dest')
            ssh.exec_command('mkdir -p ' + args.upload_dest)[1].read()
            uploaded = 0
            for src in local.rglob('*'):
                if src.is_file():
                    rel = src.relative_to(local).as_posix()
                    dst = args.upload_dest.rstrip('/') + '/' + rel
                    parent = dst.rsplit('/', 1)[0]
                    ssh.exec_command('mkdir -p ' + parent)[1].read()
                    ssh.open_sftp().put(str(src), dst)
                    uploaded += 1
            if uploaded == 0:
                raise RuntimeError('upload directory contained no files')
            print('UPLOAD_COMPLETE files=%d' % uploaded, flush=True)
            return
        inp, out, err = ssh.exec_command('/root/miniconda3/bin/python -' if args.script else args.command, timeout=args.timeout)
        if args.script:
            inp.write(Path(args.script).read_text(encoding='utf-8'))
            inp.channel.shutdown_write()
        print(out.read().decode('utf-8', errors='replace'))
        print(err.read().decode('utf-8', errors='replace'), file=sys.stderr)
        code = out.channel.recv_exit_status()
        if code:
            raise RuntimeError('Remote command exit code: ' + str(code))
    finally:
        ssh.close()


if __name__ == '__main__':
    main()
