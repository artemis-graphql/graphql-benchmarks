using GreenDonut;
using HotChocolate;
using HotChocolate.Types;
using HotChocolate.Types.Relay;

namespace Bench;

public enum Genre
{
    Fiction,
    Mystery,
    Science,
    History,
    Fantasy,
}

public sealed class Book
{
    [ID]
    public required string Id { get; init; }
    public required string Title { get; init; }
    public required int Year { get; init; }
    public required int Pages { get; init; }
    public required double Rating { get; init; }
    public required Genre Genre { get; init; }

    [GraphQLIgnore]
    public required int AuthorId { get; init; }

    public async Task<Author> GetAuthorAsync(AuthorByIdDataLoader loader, CancellationToken cancellationToken)
        => (await loader.LoadAsync(AuthorId, cancellationToken))!;
}

public sealed class Author
{
    [ID]
    public required string Id { get; init; }
    public required string Name { get; init; }

    [GraphQLIgnore]
    public required int Number { get; init; }

    public IReadOnlyList<Book> GetBooks([Service] Library library) => library.BooksOf(this);
}

public sealed record AddBookInput(
    string Title,
    int Year,
    int Pages,
    double Rating,
    Genre Genre,
    [property: ID] string AuthorId);

public sealed class AuthorByIdDataLoader(Library library, IBatchScheduler scheduler, DataLoaderOptions options)
    : BatchDataLoader<int, Author>(scheduler, options)
{
    protected override Task<IReadOnlyDictionary<int, Author>> LoadBatchAsync(
        IReadOnlyList<int> keys,
        CancellationToken cancellationToken)
    {
        var authors = new Dictionary<int, Author>(keys.Count);
        foreach (var key in keys)
        {
            authors[key] = library.Author(key);
        }

        return Task.FromResult<IReadOnlyDictionary<int, Author>>(authors);
    }
}

public sealed class Query
{
    public string Hello() => "world";

    public Book? Book([ID] string id, [Service] Library library) => library.BookById(id);

    public IEnumerable<Book> Books(int first, [Service] Library library) => library.Books(first);

    public IEnumerable<Author> Authors(int first, [Service] Library library) => library.Authors(first);
}

public sealed class Mutation
{
    public Book AddBook(AddBookInput input) => new()
    {
        Id = (Library.BookCount + 1).ToString(),
        Title = input.Title,
        Year = input.Year,
        Pages = input.Pages,
        Rating = input.Rating,
        Genre = input.Genre,
        AuthorId = int.Parse(input.AuthorId),
    };
}
