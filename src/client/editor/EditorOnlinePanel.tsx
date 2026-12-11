import { memo, useId, useState } from 'react';
import { useAtomValue, useStore } from 'jotai';
import { onlinePuzzleIdAtom } from '../state/onlinePuzzle.ts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { puzzleEditQueryOptions } from '../routes/_layout.create.$puzzleId.tsx';
import { ResourceStatus } from '../online/data.ts';
import { FaCheckSquare, FaHeart } from 'react-icons/fa';
import Loading from '../components/Loading.tsx';
import { Compressor } from '@logic-pad/core/data/serializer/compressor/allCompressors';
import { Serializer } from '@logic-pad/core/data/serializer/allSerializers';
import { getGridAtom, metadataAtom, solutionAtom } from '../state/grid.ts';
import storedRedirect from '../router/storedRedirect.ts';
import { useOnline } from '../state/online.ts';
import RatedDifficulty from '../metadata/RatedDifficulty.tsx';
import { api, ApiError, queryClient } from '../online/api.ts';
import { Link, useNavigate } from '@tanstack/react-router';
import toast from 'react-hot-toast';
import { cn, pluralize, safeClipboard, toRelativeDate } from '../uiHelper.ts';
import { SolutionHandling } from '../router/linkLoaderValidator.tsx';

// million-ignore
const SignInWithProgress = memo(function SignInWithProgress() {
  const metadata = useAtomValue(metadataAtom);
  const grid = useAtomValue(getGridAtom);
  const solution = useAtomValue(solutionAtom);
  const navigate = useNavigate();
  return (
    <button
      className="btn btn-primary"
      onClick={async () => {
        const data = await Compressor.compress(
          Serializer.stringifyPuzzle({ ...metadata, grid, solution })
        );
        await navigate({
          to: '/auth',
          search: {
            redirect: storedRedirect.set({
              to: '/create',
              search: {
                loader: SolutionHandling.LoadVisible,
                d: data,
              },
            }),
          },
          ignoreBlocker: true,
        });
      }}
    >
      Sign in / sign up
    </button>
  );
});

// million-ignore
const UploadPuzzle = memo(function UploadPuzzle() {
  const uploadPuzzle = useMutation({
    mutationFn: (data: Parameters<typeof api.createPuzzle>) => {
      return api.createPuzzle(...data);
    },
    onError(error) {
      toast.error(error.message);
    },
  });
  const metadata = useAtomValue(metadataAtom);
  const grid = useAtomValue(getGridAtom);
  const navigate = useNavigate();

  if (uploadPuzzle.isPending) {
    return (
      <button className="btn btn-primary btn-disabled">
        <Loading />
      </button>
    );
  }

  if (uploadPuzzle.isSuccess) {
    return (
      <button className="btn btn-primary btn-disabled">Redirecting...</button>
    );
  }

  return (
    <button
      className="btn btn-primary"
      onClick={async () => {
        const data = await Compressor.compress(Serializer.stringifyGrid(grid));
        const puzzle = await uploadPuzzle.mutateAsync([
          metadata.title,
          metadata.description,
          metadata.difficulty,
          data,
        ]);
        await navigate({
          to: `/create/${puzzle.id}`,
          ignoreBlocker: true,
        });
      }}
    >
      Upload puzzle
    </button>
  );
});

// million-ignore
const DeletePuzzle = memo(function DeletePuzzle() {
  const id = useAtomValue(onlinePuzzleIdAtom);
  const navigate = useNavigate();
  const metadata = useAtomValue(metadataAtom);
  const grid = useAtomValue(getGridAtom);
  const solution = useAtomValue(solutionAtom);
  const deletePuzzle = useMutation({
    mutationFn: async (puzzleId: string) => {
      await api.deletePuzzle(puzzleId);
    },
    onError(error) {
      toast.error(error.message);
    },
  });

  if (deletePuzzle.isPending) {
    return (
      <button className="btn btn-error btn-disabled">
        <Loading />
      </button>
    );
  }

  if (deletePuzzle.isSuccess) {
    return (
      <button className="btn btn-error btn-disabled">Redirecting...</button>
    );
  }

  return (
    <button
      className="btn btn-error"
      onClick={async () => {
        await deletePuzzle.mutateAsync(id!);
        const data = await Compressor.compress(
          Serializer.stringifyPuzzle({ ...metadata, grid, solution })
        );
        await navigate({
          to: '/create',
          search: {
            loader: SolutionHandling.LoadVisible,
            d: data,
          },
          ignoreBlocker: true,
        });
      }}
    >
      Delete puzzle
    </button>
  );
});

// million-ignore
const PublishPuzzle = memo(function PublishPuzzle() {
  const modalId = useId();
  const { me } = useOnline();
  const id = useAtomValue(onlinePuzzleIdAtom);
  const metadata = useAtomValue(metadataAtom);
  const grid = useAtomValue(getGridAtom);
  const [isUnlisted, setUnlisted] = useState(false);
  const {
    isPending,
    isSuccess,
    error,
    reset,
    mutateAsync: publishPuzzle,
  } = useMutation({
    mutationFn: async ([status, ...data]: [
      ResourceStatus,
      ...Parameters<typeof api.savePuzzle>,
    ]) => {
      await api.savePuzzle(...data);
      return await api.publishPuzzle(data[0], status);
    },
    onError(error) {
      if (!(error instanceof ApiError) || error.status !== 451)
        toast.error(error.message);
    },
    async onSuccess() {
      await queryClient.refetchQueries({
        queryKey: ['puzzle', 'edit', id],
      });
    },
  });

  return (
    <>
      {me && me.supporter > 0 ? (
        <fieldset className="fieldset">
          <label className="label cursor-pointer gap-12">
            <div className="flex flex-col grow">
              <span className="whitespace-normal text-base text-base-content">
                Publish as unlisted
              </span>
              <span className="whitespace-normal text-sm">
                Unlisted puzzles cannot be found through browsing or searching,
                but can be accessed by anyone with the link.
              </span>
            </div>
            <input
              type="checkbox"
              className="toggle shrink-0"
              checked={isUnlisted}
              onChange={e => setUnlisted(e.target.checked)}
            />
          </label>
        </fieldset>
      ) : (
        <p className="text-sm">
          <Link className="link" target="_blank" to="/support">
            Become a supporter
          </Link>{' '}
          to publish unlisted puzzles.
        </p>
      )}
      <button
        className={cn(
          'btn btn-primary',
          isPending || (isSuccess && 'btn-disabled')
        )}
        onClick={async () => {
          await publishPuzzle([
            isUnlisted ? ResourceStatus.Unlisted : ResourceStatus.Public,
            id!,
            metadata.title,
            metadata.description,
            metadata.difficulty,
            await Compressor.compress(Serializer.stringifyGrid(grid)),
          ]);
          await queryClient.refetchQueries({
            queryKey: ['puzzle', 'edit', id],
          });
        }}
      >
        {isSuccess ? (
          'Refreshing...'
        ) : isPending ? (
          <Loading />
        ) : isUnlisted ? (
          'Publish unlisted puzzle'
        ) : (
          'Publish public puzzle'
        )}
      </button>
      {error instanceof ApiError && error.status === 451 && (
        <dialog
          id={`publishExternalPuzzleModal-${modalId}`}
          className="modal modal-open"
        >
          <div className="modal-box flex flex-col gap-4 text-base font-thin">
            <h3 className="font-bold text-xl text-accent">
              Failed to publish your puzzle
            </h3>
            <p className="my-2">{error.message}</p>
            <p>
              Logic Pad is a place for creators to share their original puzzles.{' '}
              <b className="font-bold">
                Uploading puzzles from other games or publications is strictly
                prohibited due to copyright restrictions.
              </b>{' '}
              Even if the similarity is unintentional, this restriction still
              applies.
            </p>
            <p>
              Attempting to upload, or circumvent restrictions to upload,
              copyrighted content will result in a ban from this platform.
            </p>
            <p>
              If you love a puzzle game and want to share it with our community,
              please create an original puzzle inspired by that game and credit
              the source in your description. This allows you to introduce
              others to the game while respecting the game creator&apos;s
              intellectual property.
            </p>
            <div className="modal-action">
              <form method="dialog">
                <button className="btn" onClick={() => reset()}>
                  I understand
                </button>
              </form>
            </div>
          </div>
          <form method="dialog" className="modal-backdrop">
            <button onClick={() => reset()}>close</button>
          </form>
        </dialog>
      )}
    </>
  );
});

const UnlistedToggle = memo(function UnlistedToggle({
  isUnlisted,
}: {
  isUnlisted: boolean;
}) {
  const id = useAtomValue(onlinePuzzleIdAtom);
  const { me } = useOnline();
  const { isPending, mutateAsync: publishPuzzle } = useMutation({
    mutationFn: async (data: Parameters<typeof api.publishPuzzle>) => {
      return await api.publishPuzzle(...data);
    },
    onError(error) {
      toast.error(error.message);
    },
    async onSuccess() {
      await queryClient.refetchQueries({
        queryKey: ['puzzle', 'edit', id],
      });
    },
  });
  if (!me || (me.supporter <= 0 && !isUnlisted)) {
    return (
      <p className="text-sm">
        <Link className="link" target="_blank" to="/support">
          Become a supporter
        </Link>{' '}
        to publish unlisted puzzles.
      </p>
    );
  }
  return (
    <fieldset
      className={cn('fieldset', isPending && 'pointer-events-none opacity-50')}
    >
      <label className="label cursor-pointer gap-12">
        <div className="flex flex-col grow">
          <span className="whitespace-normal text-base text-base-content">
            Set puzzle to unlisted
          </span>
          <span className="whitespace-normal text-sm">
            Unlisted puzzles cannot be found through browsing or searching, but
            can be accessed by anyone with the link.
          </span>
        </div>
        {isPending ? (
          <Loading className="w-12" />
        ) : (
          <input
            type="checkbox"
            className="toggle shrink-0"
            checked={isUnlisted}
            onChange={async e => {
              await publishPuzzle([
                id!,
                e.target.checked
                  ? ResourceStatus.Unlisted
                  : ResourceStatus.Public,
              ]);
            }}
          />
        )}
      </label>
    </fieldset>
  );
});

const CopySolveLinkButton = memo(function CopySolveLink() {
  const id = useAtomValue(onlinePuzzleIdAtom);
  const store = useStore();
  return (
    <button
      className="btn btn-soft flex-1"
      onClick={async () => {
        const url = new URL(window.location.href);
        if (id) {
          url.pathname = '/solve/' + id;
        } else {
          const grid = store.get(getGridAtom);
          const solution = store.get(solutionAtom);
          const metadata = store.get(metadataAtom);
          const data = await Compressor.compress(
            Serializer.stringifyPuzzle({
              ...metadata,
              grid,
              solution,
            })
          );
          url.searchParams.set('d', data);
          url.pathname = '/solve';
        }
        await safeClipboard.writeText(url.href);
        toast.success('Link copied!');
      }}
    >
      Copy solve link
    </button>
  );
});

const GoToSolveButton = memo(function GoToSolveButton() {
  const store = useStore();
  const navigate = useNavigate();
  return (
    <button
      className="btn btn-soft flex-1"
      onClick={async () => {
        const grid = store.get(getGridAtom);
        const solution = store.get(solutionAtom);
        const metadata = store.get(metadataAtom);
        const data = await Compressor.compress(
          Serializer.stringifyPuzzle({
            ...metadata,
            grid,
            solution,
          })
        );
        await navigate({
          to: '/solve',
          search: {
            d: data,
          },
        });
      }}
    >
      Go to solve page
    </button>
  );
});

// million-ignore
export default memo(function EditorOnlinePanel() {
  const { isOnline, me } = useOnline();
  const id = useAtomValue(onlinePuzzleIdAtom);
  const { data, isPending } = useQuery(puzzleEditQueryOptions(id));

  if (!!id && isPending) {
    return <Loading />;
  }

  if (!id || !data) {
    return (
      <div className="flex flex-col gap-4 p-8 bg-base-200 text-base-content rounded-box shadow-sm w-full animate-online-tab">
        <p className="text-2xl font-bold">Editing locally</p>
        {!isOnline ? (
          <p>Go online to upload your puzzle and access it from anywhere.</p>
        ) : !me ? (
          <>
            <p>
              Sign in to upload your puzzle and access it from anywhere. Your
              will keep your current progress by signing in with the button
              below.
            </p>
            <div className="self-stretch flex items-center gap-4">
              <CopySolveLinkButton />
              <GoToSolveButton />
            </div>
            <SignInWithProgress />
          </>
        ) : (
          <>
            <p>
              Upload your puzzle to access it from anywhere. Your puzzle will be
              kept as a private draft until you publish it.
            </p>
            <p>Only upload puzzles that you created yourself.</p>
            <div className="self-stretch flex items-center gap-4">
              <CopySolveLinkButton />
              <GoToSolveButton />
            </div>
            <UploadPuzzle />
          </>
        )}
      </div>
    );
  }

  if (data.status === ResourceStatus.Private) {
    return (
      <div className="flex flex-col gap-4 p-8 bg-base-200 text-base-content rounded-box shadow-sm w-full animate-online-tab">
        <p className="text-2xl font-bold">Online information</p>
        <div className="flex gap-2 items-center">
          <div className="badge badge-lg badge-neutral p-4">Private</div>
        </div>
        <div>Created {toRelativeDate(new Date(data.createdAt))}</div>
        <DeletePuzzle />
        <div className="divider" />
        <p className="text-2xl font-bold">Publish puzzle</p>
        <p>
          Publish this puzzle for public access when it is ready to be solved.
        </p>
        <ul className="list-disc list-inside">
          <li>Completion statistics will be available after publish.</li>
          <li>
            You can update the puzzle after publishing, but statistics will not
            be reset.
          </li>
          <li>You cannot unpublish a puzzle.</li>
          <li>Do not publish unfinished puzzles.</li>
        </ul>
        <PublishPuzzle />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-8 bg-base-200 text-base-content rounded-box shadow-sm w-full animate-online-tab">
      <p className="text-2xl font-bold">Online information</p>
      <div className="flex gap-4 items-center flex-wrap">
        <div className="badge badge-lg badge-info p-4 capitalize">
          {data.status}
        </div>
        <span className="flex gap-4 items-center flex-wrap">
          <span className="badge badge-lg p-4 badge-neutral whitespace-nowrap">
            <FaCheckSquare className="inline-block me-2" />{' '}
            {pluralize(data.solveCount)`solve``solves`}
          </span>
          <span className="badge badge-lg p-4 badge-neutral whitespace-nowrap">
            <FaHeart className="inline-block me-2" />{' '}
            {pluralize(data.loveCount)`love``loves`}
          </span>
        </span>
      </div>
      <div>
        Created {toRelativeDate(new Date(data.createdAt))}
        <br />
        {data.publishedAt
          ? `Published ${toRelativeDate(new Date(data.publishedAt))}`
          : ''}
      </div>
      <RatedDifficulty
        collapsible={false}
        ratedDifficulty={data.ratedDifficulty}
      />
      <UnlistedToggle isUnlisted={data.status === ResourceStatus.Unlisted} />
      <div className="self-stretch flex items-center gap-4">
        <CopySolveLinkButton />
        <Link
          className="btn btn-primary flex-1"
          to="/solve/$puzzleId"
          params={{ puzzleId: id }}
        >
          Go to solve page
        </Link>
      </div>
    </div>
  );
});
