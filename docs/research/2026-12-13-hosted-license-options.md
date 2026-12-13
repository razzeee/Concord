# License options for hosted Concord

Only [AGPL-3.0, sections 0 and 13][agpl] requires someone who modifies Concord to offer all remote users the Corresponding Source of the version they use. The offer must be prominent and provide free network access. Running an unchanged server does not trigger section 13. [Apache-2.0, sections 2 to 4][apache] and [MIT][mit] let operators keep server changes private, even when they distribute binaries.

## Distributing container images

- [AGPL-3.0, sections 1 and 4 to 6][agpl]: Include the license and preserve notices. For modifications, mark changes and dates, license the whole covered work under the AGPL and check the interactive notice requirements. For registry downloads, section 6(d) allows equivalent access to matching source at no extra charge. If hosted elsewhere, put directions beside the image. Include the scripts needed to build, install and run the covered work.
- [Apache-2.0, section 4][apache]: Include the license, mark modified files prominently and preserve applicable notices in distributed source. If upstream supplies a `NOTICE` file, include its relevant attribution notices in a readable form with derivative works.
- [MIT][mit]: Include the copyright and permission notices in all copies or substantial portions.

## Accepting contributions

[Apache-2.0, sections 1 to 5][apache] applies its terms to intentional submissions for inclusion unless the submitter states otherwise or a separate agreement governs. It grants rights to specified contributor patent claims and terminates those rights for certain patent suits. [AGPL-3.0, sections 10 and 11][agpl] grants downstream recipients rights directly from the original licensors and covers contributors' essential patent claims. [MIT][mit] has no explicit patent grant. Neither MIT nor AGPL has Apache's submission rule.

## Separate review before release

- Verify rights to existing code and assets, including permission for any planned dual licensing. Record terms for future contributions. [GitHub's contribution terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#6-contributions-under-repository-license) rely on a repository license notice and defer to separate agreements. Do not assume a new notice covers earlier submissions.
- Audit the [server images](../../Dockerfile), [web image](../../apps/web/Dockerfile) and [compiled ACP downloads](../../scripts/build-acp-downloads.sh) for dependency, runtime, base image and asset licenses. Check browser bundles and downloads even for hosted deployments. Users receive copies. Under [AGPL-3.0, sections 0, 5 and 6][agpl], distinguish parts of the covered work from independent programs packaged alongside it.
- If choosing AGPL, decide whether to allow later versions under [section 14][agpl]. Test the remote source offer and registry source access separately against each released build.

[agpl]: https://www.gnu.org/licenses/agpl-3.0.txt
[apache]: https://www.apache.org/licenses/LICENSE-2.0.txt
[mit]: https://opensource.org/license/mit
