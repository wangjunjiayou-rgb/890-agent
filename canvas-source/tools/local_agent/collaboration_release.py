"""Registered native root-collaboration release for captured conversations."""
from .configuration_execution_release import RELEASE

PARENT_SHA256 = '6edae16ac2e5225044277a35a660e54e52785e096da31b91562b5aa66668ffdf'
SHA256 = '6edae16ac2e5225044277a35a660e54e52785e096da31b91562b5aa66668ffdf'


def for_identity(identity):
    from . import configuration_launcher as launcher
    parent = launcher._release_for(identity, compatible_successor=True)
    release = RELEASE
    if (parent['sha256'] != PARENT_SHA256 or not release or release['sha256'] != SHA256
            or parent['version'] != release['version']):
        raise launcher.LauncherError('collaboration')
    return dict(release)
