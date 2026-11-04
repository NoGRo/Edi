using Edi.Core.Funscript.Command;
using Edi.Core.Funscript.FileJson;
using Edi.Core.Device.Interfaces;
using Edi.Core.Gallery;
using Edi.Core.Gallery.Definition;
using Edi.Core.Gallery.EStimAudio;
using Edi.Core.Gallery.Funscript;
using Edi.Core.Gallery.Index;
using Edi.Core.Services;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace Edi.Core.Tests.Gallery;

public class RepositoryManagerTests
{
    [Fact]
    public void ResolvingProvidersDoesNotCreateDeviceRepositories()
    {
        var temporaryDirectory = Path.Combine(
            Path.GetTempPath(),
            "edi-provider-resolution-tests",
            Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temporaryDirectory);

        try
        {
            var services = new ServiceCollection();
            services.AddLogging();
            services.AddEdi(
                Path.Combine(temporaryDirectory, "EdiConfig.json"));

            using var serviceProvider = services.BuildServiceProvider();
            var manager =
                serviceProvider.GetRequiredService<RepositoryManager>();

            Assert.NotEmpty(
                serviceProvider.GetServices<IDeviceProvider>());
            Assert.True(manager.IsCreated<DefinitionRepository>());
            Assert.False(manager.IsCreated<FunscriptRepository>());
            Assert.False(manager.IsCreated<IndexRepository>());
            Assert.False(manager.IsCreated<AudioRepository>());
        }
        finally
        {
            Directory.Delete(temporaryDirectory, recursive: true);
        }
    }

    [Fact]
    public async Task CreatesAndInitializesOnlyTheRequestedRepository()
    {
        var firstDirectory = CreateGalleryDirectory();
        var secondDirectory = CreateGalleryDirectory();

        try
        {
            var configPath = Path.Combine(firstDirectory, "EdiConfig.json");
            var userConfigPath = Path.Combine(firstDirectory, "UserConfig.json");
            var configuration = new ConfigurationManager(configPath, userConfigPath);
            var definitions = new DefinitionRepository(configuration);

            var services = new ServiceCollection();
            services.AddSingleton(configuration);
            services.AddSingleton(definitions);
            services.AddSingleton<ILogger<FunscriptRepository>>(
                NullLogger<FunscriptRepository>.Instance);
            services.AddSingleton<ILogger<AudioRepository>>(
                NullLogger<AudioRepository>.Instance);

            using var serviceProvider = services.BuildServiceProvider();
            var manager = new RepositoryManager(serviceProvider, definitions);

            await manager.ChangePath(firstDirectory);

            Assert.True(manager.IsCreated<DefinitionRepository>());
            Assert.False(manager.IsCreated<FunscriptRepository>());
            Assert.False(manager.IsCreated<IndexRepository>());
            Assert.False(manager.IsCreated<AudioRepository>());

            var funscripts =
                await manager.GetRepositoryAsync<FunscriptRepository>();

            Assert.NotNull(funscripts.Get("hit", "default"));
            Assert.True(manager.IsCreated<FunscriptRepository>());
            Assert.False(manager.IsCreated<IndexRepository>());
            Assert.False(manager.IsCreated<AudioRepository>());

            File.Delete(Path.Combine(secondDirectory, "hit.funscript"));
            await manager.ChangePath(secondDirectory);

            Assert.Null(funscripts.Get("hit", "default"));
            Assert.False(manager.IsCreated<IndexRepository>());
            Assert.False(manager.IsCreated<AudioRepository>());
        }
        finally
        {
            Directory.Delete(firstDirectory, recursive: true);
            Directory.Delete(secondDirectory, recursive: true);
        }
    }

    [Fact]
    public void GalleryBundlerClearReleasesPreviouslyAddedGalleries()
    {
        var temporaryDirectory = Path.Combine(
            Path.GetTempPath(),
            "edi-bundler-tests",
            Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temporaryDirectory);

        try
        {
            var configuration = new ConfigurationManager(
                Path.Combine(temporaryDirectory, "EdiConfig.json"),
                Path.Combine(temporaryDirectory, "UserConfig.json"));
            var bundler = new GalleryBundler(configuration);

            bundler.Clear();
            bundler.Add(CreateFunscriptGallery("first"), "default");
            Assert.Equal(1, bundler.RetainedGalleryCount);

            bundler.Clear();

            Assert.Equal(0, bundler.RetainedGalleryCount);
        }
        finally
        {
            Directory.Delete(temporaryDirectory, recursive: true);
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task GalleryBundlesResolveVariantsAndRegenerateOnReload(bool perGallery, bool disableBundler)
    {
        var directory = CreateGalleryDirectory();
        try
        {
            var configPath = Path.Combine(directory, "EdiConfig.json");
            var configJson = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(configPath))!;
            configJson["GalleryBundler"]!["BundlePerGallery"] = perGallery;
            configJson["GalleryBundler"]!["DisableBundler"] = disableBundler;
            File.WriteAllText(configPath, configJson.ToJsonString());
            var configuration = new ConfigurationManager(configPath, Path.Combine(directory, "UserConfig.json"));
            var definitions = new DefinitionRepository(configuration);
            var bundler = new GalleryBundler(configuration)
            {
                OutputDirectory = Path.Combine(directory, "Bundles")
            };
            var variantPath = Path.Combine(directory, "scene.fast.funscript");
            File.WriteAllText(variantPath,
                """{"actions":[{"at":0,"pos":37},{"at":1000,"pos":37},{"at":2000,"pos":37}]}""");
            File.Copy(Path.Combine(directory, "scene-two.funscript"), Path.Combine(directory, "scene-two.fast.funscript"));
            File.WriteAllText(Path.Combine(directory, "BundleDefinition.txt"), "-custom\nscene\nscene-two");

            var services = new ServiceCollection();
            services.AddSingleton(configuration);
            services.AddSingleton(definitions);
            services.AddSingleton(bundler);
            services.AddSingleton<ILogger<FunscriptRepository>>(NullLogger<FunscriptRepository>.Instance);
            using var provider = services.BuildServiceProvider();
            var manager = new RepositoryManager(provider, definitions);
            await manager.ChangePath(directory);
            var repository = await manager.GetRepositoryAsync<IndexRepository>();

            var scene = repository.Get("scene", "default");
            var fast = repository.Get("scene", "fast");
            var hit = repository.Get("hit", "default");
            Assert.Equal("fast", fast.Variant);
            Assert.Contains(fast.Actions, action => action.pos == 37);
            if (perGallery)
                Assert.StartsWith("scene.", scene.Bundle);
            else
                Assert.Equal("custom", scene.Bundle);
            Assert.Equal("default", repository.Get("hit", "fast").Variant);
            Assert.Equal(perGallery, scene.Assets.Values.First().FullName == fast.Assets.Values.First().FullName);
            Assert.Equal(perGallery, scene.Assets.Values.First().FullName != repository.Get("scene-two", "default").Assets.Values.First().FullName);
            foreach (var format in new[] { "csv", "funscript" })
            {
                Assert.Equal(fast.Assets.Values.Single(x => x.Extension == $".{format}").FullName,
                    repository.GetBundle($"{fast.Bundle}.fast", format).FullName);
                Assert.True(repository.GetBundle($"{fast.Bundle}.fast", format).Exists);
            }
            if (perGallery)
            {
                Assert.True(Math.Abs(scene.StartTime - fast.StartTime) >= scene.Duration);
                Assert.Equal(10, Directory.GetFiles(bundler.OutputDirectory).Length);
                Assert.Equal(hit.Assets.Values.Single(x => x.Extension == ".csv").FullName,
                    repository.GetBundle($"{hit.Bundle}.fast", "csv").FullName);
            }

            await manager.ChangePath(directory);
            Assert.Equal(fast.Bundle, repository.Get("scene", "fast").Bundle);

            File.WriteAllText(variantPath,
                """{"actions":[{"at":0,"pos":73},{"at":1000,"pos":73},{"at":2000,"pos":73}]}""");
            await manager.ChangePath(directory);
            var updated = repository.Get("scene", "fast");
            Assert.Equal(perGallery, updated.Bundle != fast.Bundle);
            Assert.Equal(hit.Bundle, repository.Get("hit", "default").Bundle);
            if (perGallery)
                Assert.All(fast.Assets.Values, file => Assert.False(File.Exists(file.FullName)));
            Assert.Contains(repository.Get("scene", "fast").Actions, action => action.pos == 73);
            Assert.DoesNotContain(repository.Get("scene", "fast").Actions, action => action.pos == 37);
            Assert.Contains("73", File.ReadAllText(repository.GetBundle($"{updated.Bundle}.fast", "funscript").FullName));

            File.Delete(variantPath);
            File.Delete(Path.Combine(directory, "hit.funscript"));
            await manager.ChangePath(directory);
            Assert.Equal("default", repository.Get("scene", "fast").Variant);
            Assert.Null(repository.Get("hit", "default"));
            if (perGallery)
            {
                Assert.Equal(8, Directory.GetFiles(bundler.OutputDirectory).Length);
                Assert.All(hit.Assets.Values, file => Assert.False(File.Exists(file.FullName)));
                var fallback = repository.Get("scene", "fast");
                Assert.Equal(repository.GetBundle($"{fallback.Bundle}.default", "csv").FullName,
                    repository.GetBundle($"{fallback.Bundle}.fast", "csv").FullName);
            }
        }
        finally { Directory.Delete(directory, recursive: true); }
    }

    [Fact]
    public void GalleryBundlerExpandsMaxTheElfFillerWithoutDuplicateTimes()
    {
        var temporaryDirectory = Path.Combine(
            Path.GetTempPath(),
            "edi-bundler-tests",
            Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temporaryDirectory);

        try
        {
            var configuration = new ConfigurationManager(
                Path.Combine(temporaryDirectory, "EdiConfig.json"),
                Path.Combine(temporaryDirectory, "UserConfig.json"));
            var bundler = new GalleryBundler(configuration);
            var gallery = CreateLoopGallery(
                "filler",
                (0, 0),
                (600, 40),
                (1200, 0));

            bundler.Clear();
            var index = bundler.Add(gallery, "default");

            Assert.Equal(7200, index.Duration);
            Assert.All(
                index.Actions.GroupBy(action => action.at),
                group => Assert.Single(group));
            Assert.Collection(
                index.Actions.Take(4),
                action => Assert.Equal((0L, 0), (action.at, action.pos)),
                action => Assert.Equal((600L, 40), (action.at, action.pos)),
                action => Assert.Equal((1200L, 0), (action.at, action.pos)),
                action => Assert.Equal((1800L, 40), (action.at, action.pos)));
        }
        finally
        {
            Directory.Delete(temporaryDirectory, recursive: true);
        }
    }

    [Fact]
    public void GalleryBundlerKeepsOneIncomingPositionAtConflictingSeam()
    {
        var temporaryDirectory = Path.Combine(
            Path.GetTempPath(),
            "edi-bundler-tests",
            Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temporaryDirectory);

        try
        {
            var configuration = new ConfigurationManager(
                Path.Combine(temporaryDirectory, "EdiConfig.json"),
                Path.Combine(temporaryDirectory, "UserConfig.json"));
            var bundler = new GalleryBundler(configuration);
            var gallery = CreateLoopGallery(
                "loop",
                (0, 0),
                (600, 40),
                (1200, 100));

            bundler.Clear();
            var index = bundler.Add(gallery, "default");
            var seam = Assert.Single(
                index.Actions,
                action => action.at == 1200);

            Assert.Equal(0, seam.pos);
            Assert.All(
                index.Actions.GroupBy(action => action.at),
                group => Assert.Single(group));
        }
        finally
        {
            Directory.Delete(temporaryDirectory, recursive: true);
        }
    }

    private static string CreateGalleryDirectory()
    {
        var temporaryDirectory = Path.Combine(
            Path.GetTempPath(),
            "edi-repository-manager-tests",
            Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temporaryDirectory);

        var fixtureDirectory = Path.Combine(
            AppContext.BaseDirectory,
            "TestData",
            "Galleries");
        foreach (var sourcePath in Directory.EnumerateFiles(fixtureDirectory))
        {
            File.Copy(
                sourcePath,
                Path.Combine(temporaryDirectory, Path.GetFileName(sourcePath)));
        }

        return temporaryDirectory;
    }

    private static FunscriptGallery CreateFunscriptGallery(string name)
    {
        var builder = new ScriptBuilder();
        builder.AddCommandMillis(100, 50);
        return new FunscriptGallery
        {
            Name = name,
            Variant = "default",
            Duration = 100,
            AxesCommands =
            {
                [Axis.Default] = builder.Generate()
            }
        };
    }

    private static FunscriptGallery CreateLoopGallery(
        string name,
        params (int Time, int Position)[] points)
    {
        var commands = new List<CmdLinear>();
        var previousTime = 0;
        foreach (var point in points)
        {
            commands.Add(new CmdLinear
            {
                AbsoluteTime = point.Time,
                Millis = point.Time - previousTime,
                Value = point.Position
            });
            previousTime = point.Time;
        }

        return new FunscriptGallery
        {
            Name = name,
            Variant = "default",
            Duration = points[^1].Time,
            Loop = true,
            Commands = commands
        };
    }
}
