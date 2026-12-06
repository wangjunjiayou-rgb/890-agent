"""Private import-only native release; ordinary captured sessions keep their release."""

PARENT_SHA256 = '6edae16ac2e5225044277a35a660e54e52785e096da31b91562b5aa66668ffdf'
RELEASE = {'version': '0.157.1',
    'path': 'tools/local_agent/vendor/configuration-launcher/0.157.1-session-import-1e8f7159/windows-x64/workbench-app-server.exe',
    'sha256': '1e8f71598cef16cb2b2ebc8972a1d3758f5963059f9659ebb826ec02943bed5a',
    'size': 210615808}


def for_identity(identity):
    from . import configuration_launcher as launcher
    parent = launcher._release_for(identity, compatible_successor=True)
    release = RELEASE
    if (parent['sha256'] != PARENT_SHA256 or not release
            or parent['version'] != release['version']):
        raise launcher.LauncherError('session-import-release')
    return dict(release)
