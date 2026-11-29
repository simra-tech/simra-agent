# Rules of this machine

This machine is shared. Several users run design jobs on it.

## Heavy jobs

One heavy job runs at a time. A heavy job is a place and route step (placement, clock tree synthesis, global routing,
detailed routing), a full flow, or a DRC or extraction run of a full block. A simulation of RTL, a lint and the
synthesis of a small block are not heavy jobs.

- The lock of the machine is the directory `/tmp/machine/heavy.lock`. A heavy job runs only while its owner holds the
  lock.
- To take the lock, make the directory (`mkdir`, which fails when the path exists). Remove it when the job ends, also
  when the job fails.
- Do not remove or change the lock of another user, and do not stop the job of another user.
- More than one user can wait for the lock.

## Files

- Keep the run directories of a design in its repository, not in `/tmp`.
