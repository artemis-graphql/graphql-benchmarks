using Bench;
using HotChocolate.Execution.Configuration;

var builder = WebApplication.CreateBuilder(args);
builder.Logging.ClearProviders();
builder.Services.AddSingleton<Library>();
builder.Services
    .AddGraphQLServer()
    .AddQueryType<Query>()
    .AddMutationType<Mutation>()
    .AddDataLoader<AuthorByIdDataLoader>()
    .ModifyServerOptions(options => options.Tool.Enable = false)
    // The cost analyzer rejects the larger list scenarios with its default limits.
    .ModifyCostOptions(options => options.EnforceCostLimits = false);

var app = builder.Build();
app.MapGraphQL();
app.Run($"http://0.0.0.0:{Environment.GetEnvironmentVariable("PORT") ?? "8000"}");
