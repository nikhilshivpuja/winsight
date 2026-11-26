using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

public sealed record ProbeContext(
    int WindowHours,
    DateTimeOffset? TargetTime,
    bool IsElevated
);

public interface IProbe
{
    string ProbeId { get; }
    bool RequiresAdmin { get; }
    Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default);
}
