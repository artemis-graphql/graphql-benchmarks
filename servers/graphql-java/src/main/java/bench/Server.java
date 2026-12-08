package bench;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import graphql.ExecutionInput;
import graphql.ExecutionResult;
import graphql.GraphQL;
import graphql.execution.preparsed.PreparsedDocumentEntry;
import graphql.execution.preparsed.PreparsedDocumentProvider;
import graphql.schema.GraphQLSchema;
import graphql.schema.idl.RuntimeWiring;
import graphql.schema.idl.SchemaGenerator;
import graphql.schema.idl.SchemaParser;
import io.javalin.Javalin;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import org.dataloader.BatchLoader;
import org.dataloader.DataLoaderFactory;
import org.dataloader.DataLoaderRegistry;

public final class Server {
    private static final int AUTHOR_COUNT = 100;
    private static final int BOOK_COUNT = 1000;
    private static final String[] GENRES = {"FICTION", "MYSTERY", "SCIENCE", "HISTORY", "FANTASY"};
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final TypeReference<Map<String, Object>> MAP = new TypeReference<>() {};

    record Book(String id, String title, int year, int pages, double rating, String genre, int authorId) {}

    record Author(String id, String name, int number) {}

    // The dataset from docs/SPEC.md, built once at startup.
    private static final List<Book> BOOKS = new ArrayList<>();
    private static final List<Author> AUTHORS = new ArrayList<>();
    private static final List<List<Book>> BOOKS_BY_AUTHOR = new ArrayList<>();

    static {
        for (int n = 1; n <= AUTHOR_COUNT; n++) {
            AUTHORS.add(new Author(String.valueOf(n), "Author " + n, n));
            BOOKS_BY_AUTHOR.add(new ArrayList<>());
        }
        for (int n = 1; n <= BOOK_COUNT; n++) {
            Book book = new Book(
                    String.valueOf(n),
                    "Book " + n,
                    1900 + n % 125,
                    100 + (n * 7) % 900,
                    (n % 50) / 10.0,
                    GENRES[n % GENRES.length],
                    (n - 1) % AUTHOR_COUNT + 1);
            BOOKS.add(book);
            BOOKS_BY_AUTHOR.get(book.authorId() - 1).add(book);
        }
    }

    private static final BatchLoader<Integer, Author> AUTHOR_BATCH_LOADER =
            ids -> CompletableFuture.completedFuture(ids.stream().map(id -> AUTHORS.get(id - 1)).toList());

    private static Book bookById(String id) {
        try {
            int n = Integer.parseInt(id);
            return n >= 1 && n <= BOOK_COUNT ? BOOKS.get(n - 1) : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static <T> List<T> first(List<T> items, int count) {
        return items.subList(0, Math.min(Math.max(count, 0), items.size()));
    }

    private static Book addBook(Map<String, Object> input) {
        return new Book(
                String.valueOf(BOOK_COUNT + 1),
                (String) input.get("title"),
                (Integer) input.get("year"),
                (Integer) input.get("pages"),
                (Double) input.get("rating"),
                (String) input.get("genre"),
                Integer.parseInt((String) input.get("authorId")));
    }

    private static GraphQL buildGraphQL() {
        var reader = new InputStreamReader(
                Server.class.getResourceAsStream("/schema.graphqls"), StandardCharsets.UTF_8);
        RuntimeWiring wiring = RuntimeWiring.newRuntimeWiring()
                .type("Query", type -> type
                        .dataFetcher("hello", env -> "world")
                        .dataFetcher("book", env -> bookById(env.getArgument("id")))
                        .dataFetcher("books", env -> first(BOOKS, env.<Integer>getArgument("first")))
                        .dataFetcher("authors", env -> first(AUTHORS, env.<Integer>getArgument("first"))))
                .type("Mutation", type -> type
                        .dataFetcher("addBook", env -> addBook(env.getArgument("input"))))
                .type("Book", type -> type
                        .dataFetcher("author", env -> env.<Integer, Author>getDataLoader("author")
                                .load(env.<Book>getSource().authorId())))
                .type("Author", type -> type
                        .dataFetcher("books", env -> BOOKS_BY_AUTHOR.get(env.<Author>getSource().number() - 1)))
                .build();
        GraphQLSchema schema = new SchemaGenerator().makeExecutableSchema(new SchemaParser().parse(reader), wiring);
        Cache<String, PreparsedDocumentEntry> documentCache = Caffeine.newBuilder().maximumSize(1000).build();
        PreparsedDocumentProvider documentProvider = (executionInput, parseAndValidate) -> {
            String query = executionInput.getQuery();
            if (query == null) {
                return CompletableFuture.completedFuture(parseAndValidate.apply(executionInput));
            }
            return CompletableFuture.completedFuture(
                    documentCache.get(query, key -> parseAndValidate.apply(executionInput)));
        };
        return GraphQL.newGraphQL(schema)
                .preparsedDocumentProvider(documentProvider)
                .build();
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) {
        GraphQL graphQL = buildGraphQL();
        int port = Integer.parseInt(System.getenv().getOrDefault("PORT", "8000"));

        Javalin.create(config -> {
            config.startup.showJavalinBanner = false;
            config.concurrency.useVirtualThreads = true;
            config.routes.post("/graphql", ctx -> {
                Map<String, Object> request = MAPPER.readValue(ctx.bodyInputStream(), MAP);
                Map<String, Object> variables = (Map<String, Object>) request.get("variables");
                // One loader registry per request.
                DataLoaderRegistry loaders = DataLoaderRegistry.newRegistry()
                        .register("author", DataLoaderFactory.newDataLoader(AUTHOR_BATCH_LOADER))
                        .build();
                ExecutionInput input = ExecutionInput.newExecutionInput()
                        .query((String) request.get("query"))
                        .operationName((String) request.get("operationName"))
                        .variables(variables == null ? Map.of() : variables)
                        .dataLoaderRegistry(loaders)
                        .build();
                ExecutionResult result = graphQL.execute(input);
                ctx.contentType("application/json").result(MAPPER.writeValueAsBytes(result.toSpecification()));
            });
        }).start("0.0.0.0", port);
    }
}
